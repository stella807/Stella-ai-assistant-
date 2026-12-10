import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearHiringCache, evidenceFor, hiringCheck, mentionCounts, normalizeDomain, setHiringFetcher, slugsFor } from "../src/hiring-check.ts";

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
    expect(JSON.stringify(a.body.matchedBy)).toMatch(/1 of 1 postings name ramp\.com/);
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
    const postings = [{ title: "x", url: "https://jobs.ashbyhq.com/x/1", publishedAt: "2026-01-01T00:00:00.000Z", text: "see notramp.com and ramp.company" }];
    expect(evidenceFor("ramp.com", { postings, mentions: mentionCounts(postings) })).toBeNull();
  });

  it("does not take a tool named in a few postings as the company: a text match needs at least half the postings", async () => {
    serve((u) => u.includes("ashbyhq.com/posting-api/job-board/linear") ? { status: 200, body: { jobs: [
      { title: "Plumber", jobUrl: "https://jobs.ashbyhq.com/linear/1", publishedAt: "2026-11-20T00:00:00Z", isListed: true, descriptionPlain: "We track work in linear.app." },
      { title: "Electrician", jobUrl: "https://jobs.ashbyhq.com/linear/2", publishedAt: "2026-11-21T00:00:00Z", isListed: true, descriptionPlain: "Family business since 1980." },
      { title: "Driver", jobUrl: "https://jobs.ashbyhq.com/linear/3", publishedAt: "2026-11-22T00:00:00Z", isListed: true, descriptionPlain: "Apply in person." },
    ] } } : null);
    const a = await hiringCheck("linear.app", NOW);
    expect(a.status).toBe(404);
    expect(String(a.body.error)).toMatch(/may be another company's/);
  });

  it("says in matchedBy how many postings name the domain", async () => {
    serve((u) => u.includes("ashbyhq.com/posting-api/job-board/ramp") ? { status: 200, body: { jobs: [1, 2, 3].map((n) => ({ title: `Role ${n}`, jobUrl: `https://jobs.ashbyhq.com/ramp/${n}`, publishedAt: `2026-11-2${n}T00:00:00Z`, isListed: true, descriptionPlain: n < 3 ? "About us: ramp.com" : "No link here." })) } } : null);
    const a = await hiringCheck("ramp.com", NOW);
    expect(a.status).toBe(200);
    expect(JSON.stringify(a.body.matchedBy)).toMatch(/2 of 3 postings name ramp\.com/);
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
  it("counts the company's site when a Greenhouse posting names it only in a link", async () => {
    serve((u) => u.includes("boards-api.greenhouse.io/v1/boards/gusto/") ? { status: 200, body: { jobs: [
      { title: "Accountant", absolute_url: "https://job-boards.greenhouse.io/gusto/jobs/1", first_published: "2026-11-20T00:00:00Z", content: "&lt;p&gt;Learn more about &lt;a href=&quot;https://gusto.com/about/careers&quot;&gt;our pay&lt;/a&gt;&lt;/p&gt;" },
    ] } } : null);
    const a = await hiringCheck("gusto.com", NOW);
    expect(a.status).toBe(200);
  });

  it("ties a board named after the domain when any posting names it", () => {
    const mk = (text: string) => ({ title: "x", url: "https://jobs.ashbyhq.com/vanta/1", publishedAt: "2026-01-01T00:00:00.000Z", text });
    const postings = [...Array(8)].map(() => mk("see vanta.com")).concat([...Array(42)].map(() => mk("Vanta is hiring")));
    const m = (ps: typeof postings) => ({ ...mentionCounts(ps), "name:vanta": ps.filter((p) => /\bvanta\b/i.test(p.text)).length });
    expect(evidenceFor("vanta.com", { postings, mentions: m(postings) })).toMatch(/8 of 50.*board named after/);
    const one = [mk("see vanta.com"), ...[...Array(25)].map(() => mk("Vanta"))];
    expect(evidenceFor("vanta.com", { postings: one, mentions: m(one) })).toMatch(/1 of 26/);
    const none = [...Array(5)].map(() => mk("Vanta"));
    expect(evidenceFor("vanta.com", { postings: none, mentions: m(none) })).toBeNull();
  });
});
