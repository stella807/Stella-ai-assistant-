import { afterEach, describe, expect, it } from "vitest";
import { clearFundingCache, fundingCheck, isPrivateAddress, legalNamesIn, normName, parseFormD, setFundingGetter, type Get } from "../src/funding-check.ts";

const NOW = new Date("2026-12-13T12:00:00Z");
const FORM_D = `<edgarSubmission><primaryIssuer><entityName>Ramp Business Corp</entityName></primaryIssuer>
  <industryGroup><industryGroupType>Other Technology</industryGroupType></industryGroup>
  <typesOfSecuritiesOffered><isEquityType>true</isEquityType></typesOfSecuritiesOffered>
  <dateOfFirstSale>
      <value>2026-10-07</value>
  </dateOfFirstSale>
  <offeringSalesAmounts><totalOfferingAmount>1850000000</totalOfferingAmount><totalAmountSold>1585000000</totalAmountSold></offeringSalesAmounts></edgarSubmission>`;
const SUBMISSIONS = { filings: { recent: { form: ["10-K", "D", "D/A", "D"], filingDate: ["2026-11-01", "2026-06-17", "2026-10-16", "2025-08-05"], accessionNumber: ["x", "0001803782-26-000002", "0001803782-26-000003", "0001803782-25-000002"] } } };

type Routes = Record<string, { status: number; body: string } | null>;
function serve(routes: Routes): string[] {
  const asked: string[] = [];
  const get: Get = async (url) => { asked.push(url); const k = Object.keys(routes).find((p) => url.includes(p)); return k === undefined ? { status: 404, body: "" } : routes[k]!; };
  setFundingGetter(get);
  return asked;
}
const sec = (entities: string[]) => ({ status: 200, body: JSON.stringify({ hits: { hits: entities.map((e, i) => ({ _id: String(1803782 + i), _source: { entity: e } })) } }) });

afterEach(() => { setFundingGetter(); clearFundingCache(); });

describe("the funding check", () => {
  it("ties a domain to its filer through the legal name on the site, and returns the newest Form D", async () => {
    const asked = serve({
      "https://ramp.com/": { status: 200, body: "<footer>&copy; 2026 Ramp Business Corporation. All rights reserved.</footer>" },
      "keysTyped=Ramp%20Business": sec(["RAMP CORP", "Ramp Business Corp", "Off Ramp LLC"]),
      "submissions/CIK0001803783.json": { status: 200, body: JSON.stringify(SUBMISSIONS) },
      "000180378226000003/primary_doc.xml": { status: 200, body: FORM_D },
    });
    const a = await fundingCheck("https://www.Ramp.com/careers", NOW);
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ filer: { name: "Ramp Business Corp", cik: 1803783 }, newest: { kind: "SEC Form D", form: "D/A", filedAt: "2026-10-16", amountSold: 1585000000, amountOffered: 1850000000, firstSale: "2026-10-07", equity: true }, formDCount: 3 });
    expect(String(a.body.summary)).toMatch(/\$1,585,000,000 sold of \$1,850,000,000 offered, first sale 2026-10-07/);
    expect(String(a.body.note)).toMatch(/does not name the round/);
    expect(asked.some((u) => u.includes("primary_doc.xml"))).toBe(true);
  });

  it("refuses, free, when the site names no legal entity, and never falls back to a brand-name search", async () => {
    const asked = serve({ "https://airtable.com": { status: 200, body: "<p>Build apps</p>" } });
    const a = await fundingCheck("airtable.com", NOW);
    expect(a.status).toBe(404);
    expect(String(a.body.error)).toMatch(/No legal entity name.*not charged/);
    expect(a.body.flip).toMatch(/legal entity name/);
    expect(asked.some((u) => u.includes("sec.gov"))).toBe(false);
  });

  it("refuses when two filers share the legal name", async () => {
    serve({ "https://gusto.com/": { status: 200, body: "© 2026 Gusto, Inc." }, keysTyped: sec(["Gusto, Inc.", "GUSTO INC"]) });
    const a = await fundingCheck("gusto.com", NOW);
    expect(a.status).toBe(404);
    expect(String(a.body.error)).toMatch(/2 SEC filers share/);
    expect(a.body.flip).toMatch(/CIK/);
  });

  it("refuses a filer that files as an investment fund", async () => {
    serve({ "https://acme.com/": { status: 200, body: "© Acme Capital LLC" }, keysTyped: sec(["Acme Capital LLC"]), submissions: { status: 200, body: JSON.stringify(SUBMISSIONS) }, primary_doc: { status: 200, body: FORM_D.replace("Other Technology", "Pooled Investment Fund") } });
    const a = await fundingCheck("acme.com", NOW);
    expect(a.status).toBe(404);
    expect(String(a.body.error)).toMatch(/pooled investment fund/);
  });

  it("says a site that cannot be read is not an answer that nothing exists, and does not cache it", async () => {
    serve({ "https://": null });
    const a = await fundingCheck("blocked.com", NOW);
    expect(a.summary).toBe("funding/unreadable");
    serve({ "https://blocked.com/": { status: 200, body: "© Blocked, Inc." }, keysTyped: sec([]) });
    expect((await fundingCheck("blocked.com", NOW)).summary).toBe("funding/none");
  });

  it("refuses a bad domain before any network call", async () => {
    const asked = serve({});
    expect((await fundingCheck("127.0.0.1", NOW)).status).toBe(400);
    expect(asked).toEqual([]);
  });
});

describe("its parts", () => {
  it("never connects to private, loopback or link-local addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.9", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ["104.16.1.1", "8.8.8.8", "2606:4700::1111"]) expect(isPrivateAddress(ip)).toBe(false);
  });

  it("reads legal names from a copyright line or a party definition", () => {
    expect(legalNamesIn("Copyright © 2019 - 2026 Mixmax, Inc. All rights reserved")).toContain("Mixmax, Inc.");
    expect(legalNamesIn('This agreement is between you and Retool, Inc. ("we", "us")')).toContain("Retool, Inc.");
    expect(legalNamesIn("Built with love in SF")).toEqual([]);
  });

  it("compares names without punctuation or the spelling of the suffix", () => {
    expect(normName("Ramp Business Corporation")).toBe(normName("Ramp Business Corp"));
    expect(normName("Acme, Incorporated")).toBe(normName("ACME INC"));
    expect(normName("RAMP CORP")).not.toBe(normName("Ramp Business Corp"));
  });

  it("parses an indefinite offering and a first sale yet to occur", () => {
    const f = parseFormD("<totalOfferingAmount>Indefinite</totalOfferingAmount><totalAmountSold>0</totalAmountSold><dateOfFirstSale><yetToOccur>true</yetToOccur></dateOfFirstSale>", { form: "D", filedAt: "2026-01-01", accession: "a", url: "u" });
    expect(f).toMatchObject({ amountOffered: null, offeredIndefinite: true, amountSold: 0, firstSale: null, firstSaleYetToOccur: true });
  });
});
