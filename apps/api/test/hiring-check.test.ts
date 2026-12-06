import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearHiringCache, evidenceFor, hiringCheck, normalizeDomain, setHiringFetcher, slugsFor } from "../src/hiring-check.ts";

const NOW = new Date("2026-12-06T12:00:00Z");
type Route = (url: string) => { status: number; body?: unknown } | null;
let calls: string[] = [];
function serve(route: Route) {
  calls = [];
  setHiringFetcher(async (url) => {
    calls.push(url);
    const r = route(url) ?? { status: 404 };
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status });
  });
}
const gh = (jobs: { url: string; at: string; title?: string }[]) => ({ jobs: jobs.map((j) => ({ title: j.title ?? "Engineer", absolute_url: j.url, first_published: j.at, updated_at: "2026-12-05T00:00:00Z" })) });

beforeEach(() => clearHiringCache());
afterEach(() => setHiringFetcher());

describe("reading a domain", () => {
  it("accepts what a buyer types and rejects anything that is not a public domain", () => {
    expect(normalizeDomain("https://www.Stripe.com/jobs?x=1")).toBe("stripe.com");
    expect(normalizeDomain("acme-labs.io")).toBe("acme-labs.io");
    for (const bad of ["", "localhost", "127.0.0.1", "10.0.0.1", "stripe", "-bad.com", "a..b.com", "http://[::1]/"]) expect(normalizeDomain(bad), bad).toBeNull();
  });

  it("makes board names from the domain's name, also for two-part country endings", () => {
    expect(slugsFor("stripe.com")).toEqual(["stripe"]);
    expect(slugsFor("acme-labs.io")).toEqual(["acme-labs", "acmelabs"]);
    expect(slugsFor("example.co.uk")).toEqual(["example"]);
  });
});

describe("the hiring check", () => {
  it("answers with the newest posting by publish date, its link, and why the board belongs to the domain", async () => {
    serve((u) => u.includes("greenhouse.io/v1/boards/stripe/") ? { status: 200, body: gh([
      { url: "https://stripe.com/jobs/search?gh_jid=1", at: "2026-11-01T10:00:00-05:00", title: "Older" },
      { url: "https://stripe.com/jobs/search?gh_jid=2", at: "2026-12-01T10:00:00-05:00", title: "Account Executive" },
    ]) } : null);
    const a = await hiringCheck("stripe.com", NOW);
    expect(a.status).toBe(200);
    expect(a.body.newest).toMatchObject({ kind: "job post", title: "Account Executive", url: "https://stripe.com/jobs/search?gh_jid=2", publishedAt: "2026-12-01T15:00:00.000Z", board: "Greenhouse" });
    expect(JSON.stringify(a.body.matchedBy)).toMatch(/link is on stripe\.com/);
    expect(a.body.openPostings).toBe(2);
    expect(a.body.asOf).toBe(NOW.toISOString());
  });

  it("calls only the three fixed board hosts, never the buyer's domain", async () => {
    serve(() => null);
    await hiringCheck("evil.example.com", NOW);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(new URL(c).hostname).toMatch(/^(boards-api\.greenhouse\.io|api\.lever\.co|api\.ashbyhq\.com)$/);
  });

  it("uses a board whose postings name the domain in their text", async () => {
    serve((u) => u.includes("ashbyhq.com/posting-api/job-board/ramp") ? { status: 200, body: { jobs: [
      { title: "Security Engineer", jobUrl: "https://jobs.ashbyhq.com/ramp/abc", publishedAt: "2026-11-20T00:00:00Z", isListed: true, descriptionPlain: "Learn more at ramp.com about us." },
    ] } } : null);
    const a = await hiringCheck("ramp.com", NOW);
    expect(a.status).toBe(200);
    expect(JSON.stringify(a.body.matchedBy)).toMatch(/text names ramp\.com/);
  });

  it("gives no answer and no charge when a board matches only by name, since it may be another company's", async () => {
    serve((u) => u.includes("api.lever.co/v0/postings/acme") ? { status: 200, body: [
      { text: "Welder", hostedUrl: "https://jobs.lever.co/acme/1", createdAt: 1796072328947, descriptionPlain: "Join Acme Steel at acmesteel.com" },
    ] } : null);
    const a = await hiringCheck("acme.com", NOW);
    expect(a.status).toBe(404);
    expect(String(a.body.error)).toMatch(/may be another company's.*not charged/i);
  });

  it("does not treat a lookalike domain in the text as a match", () => {
    expect(evidenceFor("ramp.com", [{ title: "x", url: "https://jobs.ashbyhq.com/x/1", publishedAt: "2026-01-01T00:00:00.000Z", text: "see notramp.com and ramp.company" }])).toBeNull();
  });

  it("never reports an unreadable board as nothing found", async () => {
    serve((u) => u.includes("greenhouse") ? { status: 429 } : null);
    const a = await hiringCheck("stripe.com", NOW);
    expect(a.status).toBe(404);
    expect(a.summary).toBe("hiring/unreadable");
    expect(String(a.body.error)).toMatch(/could not be read.*not an answer that nothing exists/i);
  });

  it("says no open posting was found on the boards checked, and names them, when no board exists", async () => {
    serve(() => null);
    const a = await hiringCheck("nobody-hires-here.com", NOW);
    expect(a.status).toBe(404);
    expect(a.summary).toBe("hiring/none");
    expect(String(a.body.error)).toMatch(/no open posting.*boards checked/i);
    expect((a.body.checked as { board: string }[]).map((c) => c.board)).toEqual(expect.arrayContaining(["Greenhouse", "Lever", "Ashby"]));
  });

  it("caches a board that does not exist, so repeated no-charge calls do not hammer the boards", async () => {
    serve(() => null);
    await hiringCheck("nobody-hires-here.com", NOW);
    const first = calls.length;
    await hiringCheck("nobody-hires-here.com", NOW);
    expect(calls.length).toBe(first);
  });

  it("rejects input that is not a domain", async () => {
    serve(() => null);
    expect((await hiringCheck("not a domain", NOW)).status).toBe(400);
    expect(calls).toEqual([]);
  });
});
