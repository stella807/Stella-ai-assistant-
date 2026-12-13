import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { isIP } from "node:net";
import { normalizeDomain } from "./hiring-check.ts";

/**
 * Funding check: given a company's web domain, its newest SEC Form D filing (a US private-offering notice), with the
 * amount sold of the amount offered, the first-sale and filed dates, and the filing's own link at sec.gov.
 *
 * Built for buyers who said funding is the signal worth paying for and asked for re-checkable rows. It is labeled a
 * Form D and never a "Series B": the filing does not name the round.
 *
 * The hard part is tying a domain to the right filer. A name search alone gets it wrong (another company with the
 * same name, or an investor fund named after the brand), so a filer is used only when the company's own site states
 * its legal name and that name matches exactly one SEC filer that is not a pooled investment fund. Anything else is
 * a free refusal that says which check failed and what would turn it into an answer.
 *
 * Fetching the buyer's domain is the one place a buyer chooses a host, so it is guarded: https only, the address is
 * checked at connect time (no private, loopback or link-local addresses, so DNS rebinding cannot reach this server's
 * network), redirects are followed only within the same domain, with a size cap and a timeout.
 */

const UA = "Safehubby funding check contact@safehubby.com";
const TIMEOUT_MS = 8_000;
const MAX_BYTES = 1_500_000;
const CACHE_MS = 6 * 60 * 60_000;
const CACHE_MAX = 300;
const SITE_PATHS = ["/", "/terms", "/privacy", "/legal", "/terms-of-service", "/privacy-policy"];

export type Get = (url: string, opts: { site: boolean }) => Promise<{ status: number; body: string } | null>;

/** True for addresses this server must never connect to on a buyer's behalf. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb") || v.startsWith("ff");
}

function safeLookup(host: string, opts: object, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) {
  dnsLookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err, "");
    const list = (addrs as LookupAddress[]).filter((a) => !isPrivateAddress(a.address));
    if (!list.length || list.length !== (addrs as LookupAddress[]).length) return cb(new Error("refused address"), "");
    if ((opts as { all?: boolean }).all) return cb(null, list);
    return cb(null, list[0]!.address, list[0]!.family);
  });
}

function httpsGet(url: string, guarded: boolean): Promise<{ status: number; body: string; location?: string } | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: { status: number; body: string; location?: string } | null) => { if (!done) { done = true; resolve(v); } };
    try {
      const req = request(url, { method: "GET", headers: { "user-agent": UA, accept: "*/*" }, timeout: TIMEOUT_MS, ...(guarded ? { lookup: safeLookup as never } : {}) }, (res) => {
        const chunks: Buffer[] = []; let size = 0;
        res.on("data", (c: Buffer) => { size += c.length; if (size > MAX_BYTES) { res.destroy(); finish({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }); } else chunks.push(c); });
        res.on("end", () => finish({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), location: res.headers.location }));
        res.on("error", () => finish(null));
      });
      req.on("timeout", () => { req.destroy(); finish(null); });
      req.on("error", () => finish(null));
      req.end();
    } catch { finish(null); }
  });
}

const realGet: Get = async (url, { site }) => {
  let current = url;
  const root = new URL(url).hostname;
  for (let hop = 0; hop < 4; hop++) {
    const res = await httpsGet(current, site);
    if (!res) return null;
    if (res.status >= 300 && res.status < 400 && res.location) {
      let next: URL;
      try { next = new URL(res.location, current); } catch { return null; }
      const same = next.hostname === root || next.hostname.endsWith(`.${root}`) || root.endsWith(`.${next.hostname}`);
      if (next.protocol !== "https:" || (site && !same)) return null;
      current = next.toString();
      continue;
    }
    return { status: res.status, body: res.body };
  }
  return null;
};

let getter: Get = realGet;
/** For tests: replace the network. Called with nothing, it goes back to the real one. */
export const setFundingGetter = (g?: Get) => { getter = g ?? realGet; };

const cache = new Map<string, { at: number; answer: FundingAnswer }>();
export const clearFundingCache = () => cache.clear();

const unescape = (s: string) => s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&copy;/g, "©").replace(/&#169;/g, "©").replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, "'");
const text = (html: string) => unescape(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
const SUFFIX = String.raw`(?:Inc\.?|LLC|L\.L\.C\.|Corp\.?|Corporation|Incorporated|Co\.|PBC|Ltd\.?|Limited)`;

/** Legal entity names a site states about itself: its copyright line, or "X, Inc. ("we", "us", "Company")". */
export function legalNamesIn(pageText: string): string[] {
  const names = new Set<string>();
  const copy = new RegExp(String.raw`(?:©|\(c\)|copyright)\s*(?:\d{4}(?:\s*[-–]\s*\d{4})?)?\s*,?\s*([A-Z][\w&.,' -]{1,60}?${SUFFIX})(?![\w])`, "gi");
  for (const m of pageText.matchAll(copy)) names.add(m[1]!.trim().replace(/[,\s]+$/, ""));
  const party = new RegExp(String.raw`([A-Z][\w&.' -]{1,50}?,?\s${SUFFIX})\s*\(\s*["“](?:we|us|our|company)`, "gi");
  for (const m of pageText.matchAll(party)) names.add(m[1]!.trim());
  // The patterns start at the first letter they can, so words before the name ("This agreement is between you and")
  // are dropped: a name starts at a capitalized word that is not a common lead-in.
  const LEAD = /^(this|the|these|our|your|you|and|or|by|between|of|with|for|all|rights|reserved|copyright|agreement|terms|is|are|operated|provided|owned)$/i;
  const clean = (n: string) => {
    const words = n.split(/\s+/);
    while (words.length > 1 && (!/^[A-Z0-9]/.test(words[0]!) || LEAD.test(words[0]!))) words.shift();
    return words.join(" ");
  };
  return [...new Set([...names].map(clean))].filter((n) => n.length <= 70 && new RegExp(String.raw`^\S+.*\s${SUFFIX}$`, "i").test(n));
}

/** Names compared without case, punctuation or the spelling of the legal suffix. */
export const normName = (s: string) => s.toLowerCase().replace(/incorporated/g, "inc").replace(/corporation/g, "corp").replace(/limited/g, "ltd").replace(/[^a-z0-9]/g, "");

export interface FormD { form: string; filedAt: string; accession: string; url: string; entityName: string; amountSold: number | null; amountOffered: number | null; offeredIndefinite: boolean; firstSale: string | null; firstSaleYetToOccur: boolean; equity: boolean | null; industryGroup: string | null }

const tag = (xml: string, name: string) => { const m = xml.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`)); return m ? m[1]! : null; };

/** The fields a buyer needs from a Form D's primary_doc.xml. */
export function parseFormD(xml: string, meta: { form: string; filedAt: string; accession: string; url: string }): FormD {
  const first = xml.match(/<dateOfFirstSale>\s*<value>\s*([^<]+?)\s*<\/value>/);
  const num = (v: string | null) => (v && /^\d+(\.\d+)?$/.test(v) ? Number(v) : null);
  const offered = tag(xml, "totalOfferingAmount");
  return {
    ...meta, entityName: tag(xml, "entityName") ?? "",
    amountSold: num(tag(xml, "totalAmountSold")), amountOffered: num(offered), offeredIndefinite: /indefinite/i.test(offered ?? ""),
    firstSale: first ? first[1]! : null, firstSaleYetToOccur: /<yetToOccur>\s*true/i.test(xml),
    equity: tag(xml, "isEquityType") === null ? null : tag(xml, "isEquityType") === "true", industryGroup: tag(xml, "industryGroupType"),
  };
}

export interface FundingAnswer { status: 200 | 400 | 404; body: Record<string, unknown>; results: number; summary: string; words?: string }

const refuse = (domain: string, reason: string, flip: string, checked: unknown[], kind = "funding/none"): FundingAnswer =>
  ({ status: 404, body: { error: `${reason} You are not charged.`, domain, flip, checked }, results: 0, summary: kind, words: domain });

async function secJson(url: string): Promise<any> {
  const r = await getter(url, { site: false });
  if (!r || r.status !== 200) return null;
  try { return JSON.parse(r.body); } catch { return null; }
}

export async function fundingCheck(input: string, now: Date): Promise<FundingAnswer> {
  const domain = normalizeDomain(input);
  if (!domain) return { status: 400, body: { error: "Give domain: a company's web domain, such as ramp.com." }, results: 0, summary: "funding/invalid" };
  const hit = cache.get(domain);
  if (hit && now.getTime() - hit.at < CACHE_MS) return hit.answer;
  const answer = await check(domain, now);
  if (answer.summary !== "funding/unreadable") {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(domain, { at: now.getTime(), answer });
  }
  return answer;
}

async function check(domain: string, now: Date): Promise<FundingAnswer> {
  const checked: { step: string; url?: string; result: string }[] = [];
  // 1. The legal name, from the company's own pages.
  const names = new Set<string>(); let readAny = false;
  for (const path of SITE_PATHS) {
    const url = `https://${domain}${path}`;
    const r = await getter(url, { site: true });
    if (r && r.status === 200) { readAny = true; legalNamesIn(text(r.body)).forEach((n) => names.add(n)); }
    checked.push({ step: "site", url, result: r ? `HTTP ${r.status}` : "not reachable" });
    if (names.size) break;
  }
  if (!readAny) return refuse(domain, `${domain} could not be read (it blocked us or did not answer), so its legal name is unknown.`, "Send a terms or privacy page on the domain that we can read, or the legal entity name.", checked, "funding/unreadable");
  if (!names.size) return refuse(domain, `No legal entity name (such as "Example, Inc.") was found on ${domain}'s own pages, and a brand-name search would tie it to the wrong filer.`, "Send the legal entity name, or a page on the domain that states it.", checked);
  // 2. Exactly one SEC filer with that name, and not an investment fund.
  const filers = new Map<string, string>();
  for (const name of names) {
    // Searched without the legal suffix ("Corporation" vs "Corp" defeats the prefix search), then compared exactly.
    const stem = name.replace(new RegExp(String.raw`[,\s]*${SUFFIX}$`, "i"), "").trim() || name;
    const d = await secJson(`https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(stem)}`);
    if (!d) return refuse(domain, "SEC's name lookup could not be read just now, so this is not an answer that nothing exists. Try again later.", "Try again later.", checked, "funding/unreadable");
    const exact = (d.hits?.hits ?? []).filter((h: any) => normName(String(h._source?.entity ?? "")) === normName(name));
    for (const h of exact) filers.set(String(h._id).padStart(10, "0"), String(h._source.entity));
    checked.push({ step: "sec-name", result: `"${name}": ${exact.length} exact filer${exact.length === 1 ? "" : "s"}` });
  }
  if (filers.size > 1) return refuse(domain, `${filers.size} SEC filers share the legal name on ${domain} (${[...filers.values()].join("; ")}), so the right one is not certain.`, "Send the filer's CIK number.", checked);
  if (!filers.size) return refuse(domain, `${[...names].join(" / ")} is named on ${domain}, but no SEC filer has exactly that name.`, "Nothing to flip unless the company files under another entity: send that entity's name. A non-US company does not file Form D.", checked);
  const [cik, entity] = [...filers][0]!;
  // 3. Its newest Form D.
  const sub = await secJson(`https://data.sec.gov/submissions/CIK${cik}.json`);
  if (!sub) return refuse(domain, "SEC's filing list could not be read just now, so this is not an answer that nothing exists. Try again later.", "Try again later.", checked, "funding/unreadable");
  const r = sub.filings?.recent ?? {};
  const idx = (r.form ?? []).map((f: string, i: number) => (f === "D" || f === "D/A" ? i : -1)).filter((i: number) => i >= 0)
    .sort((a: number, b: number) => String(r.filingDate[b]).localeCompare(String(r.filingDate[a])));
  checked.push({ step: "sec-filings", result: `${idx.length} Form D filing${idx.length === 1 ? "" : "s"} for CIK ${Number(cik)}` });
  if (!idx.length) return refuse(domain, `${entity} (CIK ${Number(cik)}) has no Form D on file.`, "Nothing to flip: no Regulation D raise is filed under this entity.", checked);
  const i = idx[0]!;
  const acc = String(r.accessionNumber[i]);
  const url = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc.replace(/-/g, "")}/primary_doc.xml`;
  const doc = await getter(url, { site: false });
  if (!doc || doc.status !== 200) return refuse(domain, "The Form D itself could not be read just now. Try again later.", "Try again later.", checked, "funding/unreadable");
  const f = parseFormD(doc.body, { form: String(r.form[i]), filedAt: String(r.filingDate[i]), accession: acc, url });
  if (/pooled investment fund/i.test(f.industryGroup ?? "")) return refuse(domain, `The only filer named on ${domain}, ${entity}, files as a pooled investment fund, not as the company.`, "Send the operating company's legal name.", checked);
  const money = (n: number | null) => (n === null ? "an undisclosed amount" : `$${n.toLocaleString("en-US")}`);
  return {
    status: 200, results: 1, summary: "funding", words: domain,
    body: {
      domain, asOf: now.toISOString(), reverifiedAt: now.toISOString(),
      filer: { name: entity, cik: Number(cik) },
      newest: { kind: "SEC Form D", ...f },
      summary: `Newest Form D for ${domain}: ${entity} filed ${f.form} on ${f.filedAt}, ${money(f.amountSold)} sold of ${f.offeredIndefinite ? "an indefinite amount" : money(f.amountOffered)} offered${f.firstSale ? `, first sale ${f.firstSale}` : f.firstSaleYetToOccur ? ", first sale yet to occur" : ""}.`,
      matchedBy: `${domain}'s own pages name "${[...names].find((n) => normName(n) === normName(entity)) ?? entity}", which matches exactly one SEC filer (CIK ${Number(cik)}).`,
      formDCount: idx.length, checked,
      note: "A Form D is a notice of a private offering; it does not name the round (Seed, Series B) or the valuation. Amounts are as filed. Open newest.url to re-check at sec.gov.",
    },
  };
}
