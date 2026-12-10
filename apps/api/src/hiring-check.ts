/**
 * Hiring check: given a company's web domain, the newest open job posting it has published on a public job board
 * (Greenhouse, Lever, Ashby), with the posting's own link and publish date, so a buyer can re-check it in a minute.
 *
 * Built for a buyer who asked for "the most recent dated public signal" for a domain. Only job posts are covered:
 * funding rounds, leadership hires and tool adoption have no free source we can read reliably yet, and the answer
 * says so instead of guessing.
 *
 * The domain is never fetched. Only three fixed board hosts are called, with a slug made from the domain's name,
 * so a buyer cannot point this server at an address of their choosing.
 *
 * A board is only used when the postings themselves tie it to the domain (a posting's link is on the domain, or its
 * text names the domain). A board found by name alone could belong to another company with the same name, and a
 * signed answer must not be wrong about who is hiring, so a name-only match gives no answer and no charge.
 *
 * Boards list open postings only, so "nothing found" means "no open posting on the boards checked", never "no
 * hiring in 12 months". A board that could not be read is reported as unreadable, never as empty.
 */

type Fetcher = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;
let fetcher: Fetcher = (url, init) => fetch(url, init);
/** For tests: replace the network. Called with nothing, it goes back to the real one. */
export const setHiringFetcher = (f?: Fetcher) => { fetcher = f ?? ((url, init) => fetch(url, init)); };

// Job board files can be several megabytes; give them time, but never hang a paid call.
const TIMEOUT_MS = 10_000;
const CACHE_MS = 60 * 60_000;
const CACHE_MAX = 500;

export interface Posting { title: string; url: string; publishedAt: string; text: string }
/** What is kept of a board: postings without their text, and how many postings name each domain (to tie a board to a
 *  domain later without keeping megabytes of descriptions in memory). */
export interface Kept { title: string; url: string; publishedAt: string }
export interface BoardRead { board: Board; slug: string; boardUrl: string; status: "found" | "no board" | "unreadable"; postings: Kept[]; mentions: Record<string, number> }
export type Board = "Greenhouse" | "Lever" | "Ashby";

/** Only the small parsed result is cached (never the multi-megabyte file), with a cap, and "no board" is cached too,
 *  so no-charge answers cannot be used to hammer the boards through us. */
const cache = new Map<string, { at: number; read: BoardRead }>();
export const clearHiringCache = () => cache.clear();

/** A plain domain like "stripe.com", from what a buyer typed ("https://www.Stripe.com/jobs"), or null if it is not one. */
export function normalizeDomain(input: string): string | null {
  let d = input.trim().toLowerCase();
  d = d.replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/^www\./, "").replace(/\.$/, "");
  if (d.length > 253 || !/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*\.[a-z]{2,24}$/.test(d)) return null;
  return d;
}

/** Board names to try, from the domain: "stripe.com" gives "stripe"; "acme-labs.io" gives "acme-labs" and "acmelabs". */
export function slugsFor(domain: string): string[] {
  const parts = domain.split(".");
  // For two-part country endings (example.co.uk, example.com.br) the name is the part before them.
  const name = parts.length >= 3 && /^(co|com|net|org|gov|ac|edu)$/.test(parts[parts.length - 2]!) ? parts[parts.length - 3]! : parts[parts.length - 2]!;
  return [...new Set([name, name.replace(/-/g, "")])].filter(Boolean);
}

const iso = (v: unknown): string | null => {
  const t = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const clean = (s: unknown) => unescape(typeof s === "string" ? s : "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
// Postings often name the company's site only inside a link, which clean() strips, so the links are kept as text too.
const withLinks = (s: unknown) => { const raw = unescape(typeof s === "string" ? s : ""); return `${clean(raw)} ${[...raw.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]).join(" ")}`.trim(); };

function boardSource(board: Board, slug: string): { api: string; boardUrl: string; parse: (data: unknown) => Posting[] | null } {
  const s = encodeURIComponent(slug);
  if (board === "Greenhouse") return {
    // content=true adds each posting's text (escaped HTML), so a board whose links stay on greenhouse.io can still be
    // tied to the domain by what its postings say.
    api: `https://boards-api.greenhouse.io/v1/boards/${s}/jobs?content=true`,
    boardUrl: `https://boards.greenhouse.io/${s}`,
    // first_published is when the posting went up; updated_at changes on every edit, so it is not a publish date.
    parse: (d) => Array.isArray((d as { jobs?: unknown }).jobs)
      ? (d as { jobs: Record<string, unknown>[] }).jobs.flatMap((j) => { const at = iso(j.first_published); return at && typeof j.absolute_url === "string" ? [{ title: clean(j.title), url: j.absolute_url, publishedAt: at, text: withLinks(j.content) }] : []; })
      : null,
  };
  if (board === "Lever") return {
    api: `https://api.lever.co/v0/postings/${s}?mode=json`,
    boardUrl: `https://jobs.lever.co/${s}`,
    parse: (d) => Array.isArray(d)
      ? (d as Record<string, unknown>[]).flatMap((j) => { const at = iso(j.createdAt); return at && typeof j.hostedUrl === "string" ? [{ title: clean(j.text), url: j.hostedUrl, publishedAt: at, text: `${clean(j.descriptionPlain)} ${clean(j.additionalPlain)}` }] : []; })
      : null,
  };
  return {
    api: `https://api.ashbyhq.com/posting-api/job-board/${s}`,
    boardUrl: `https://jobs.ashbyhq.com/${s}`,
    parse: (d) => Array.isArray((d as { jobs?: unknown }).jobs)
      ? (d as { jobs: Record<string, unknown>[] }).jobs.flatMap((j) => { const at = iso(j.publishedAt); return at && j.isListed !== false && typeof j.jobUrl === "string" ? [{ title: clean(j.title), url: j.jobUrl, publishedAt: at, text: clean(j.descriptionPlain) }] : []; })
      : null,
  };
}

async function readBoard(board: Board, slug: string, now: Date): Promise<BoardRead> {
  const key = `${board}:${slug}`;
  const hit = cache.get(key);
  if (hit && now.getTime() - hit.at < CACHE_MS) return hit.read;
  const src = boardSource(board, slug);
  const base = { board, slug, boardUrl: src.boardUrl };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let read: BoardRead;
  try {
    const res = await fetcher(src.api, { headers: { "user-agent": "safehubby.com", accept: "application/json" }, signal: controller.signal });
    if (res.status === 404) read = { ...base, status: "no board", postings: [], mentions: {} };
    else if (!res.ok) read = { ...base, status: "unreadable", postings: [], mentions: {} };
    else {
      const postings = src.parse(await res.json());
      read = postings
        ? { ...base, status: "found", postings: postings.map(({ title, url, publishedAt }) => ({ title, url, publishedAt })), mentions: { ...mentionCounts(postings), [`name:${slug}`]: postings.filter((p) => new RegExp(`\\b${slug.replace(/[^a-z0-9]/gi, "")}\\b`, "i").test(`${p.title} ${p.text}`)).length } }
        : { ...base, status: "unreadable", postings: [], mentions: {} };
    }
  } catch {
    read = { ...base, status: "unreadable", postings: [], mentions: {} };
  } finally { clearTimeout(timer); }
  // An unreadable board is not cached: the next call tries again.
  if (read.status !== "unreadable") {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(key, { at: now.getTime(), read });
  }
  return read;
}

const DOMAIN_IN_TEXT = /(?<![a-z0-9.-])(?:www\.)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?![a-z0-9-])/gi;
/** For each domain named in the postings' text, how many postings name it (each posting counted once). Top 200 kept. */
export function mentionCounts(postings: Posting[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const p of postings) {
    const seen = new Set<string>();
    for (const m of p.text.matchAll(DOMAIN_IN_TEXT)) seen.add(m[1]!.toLowerCase());
    for (const d of seen) counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]).slice(0, 200));
}

const hostOf = (url: string) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };

/** How the postings tie this board to the domain, or null when nothing in them does. A link on the domain is enough;
 *  a mention in the text must be in at least half the postings, because one posting can name a tool it uses
 *  ("we use linear.app") without being that company. */
export function evidenceFor(domain: string, read: Pick<BoardRead, "postings" | "mentions">): string | null {
  const onDomain = read.postings.find((p) => { const h = hostOf(p.url); return h === domain || h.endsWith(`.${domain}`); });
  if (onDomain) return `a posting's link is on ${domain} (${onDomain.url})`;
  const total = read.postings.length, named = read.mentions[domain] ?? 0;
  if (total > 0 && named >= Math.max(1, Math.ceil(total / 2))) return `${named} of ${total} postings name ${domain} in their text`;
  // The board is named after the domain: one posting naming the domain ties it there when most postings also use the
  // company's name, so a stray tool link on another company's same-named board does not count.
  const byName = Math.max(0, ...slugsFor(domain).map((n) => read.mentions[`name:${n}`] ?? 0));
  if (total > 0 && named >= 1 && byName >= Math.ceil(total / 2)) return `${named} of ${total} postings name ${domain} in their text (board named after ${domain})`;
  return null;
}

export interface HiringAnswer { status: 200 | 400 | 404; body: Record<string, unknown>; results: number; summary: string; words?: string }

export async function hiringCheck(input: string, now: Date): Promise<HiringAnswer> {
  const domain = normalizeDomain(input);
  if (!domain) return { status: 400, body: { error: "Give domain: a company's web domain, such as stripe.com." }, results: 0, summary: "hiring/invalid" };
  const boards: Board[] = ["Greenhouse", "Lever", "Ashby"];
  const reads = await Promise.all(slugsFor(domain).flatMap((slug) => boards.map((b) => readBoard(b, slug, now))));
  const checked = reads.map((r) => ({ board: r.board, url: r.boardUrl, status: r.status, ...(r.status === "found" ? { openPostings: r.postings.length } : {}) }));
  const matched = reads.flatMap((r) => { const ev = r.status === "found" ? evidenceFor(domain, r) : null; return ev ? [{ r, ev }] : []; });
  const unreadable = reads.some((r) => r.status === "unreadable");
  const nameOnly = reads.some((r) => r.status === "found" && r.postings.length > 0 && !evidenceFor(domain, r));
  if (!matched.length) {
    const why = unreadable
      ? "Some job boards could not be read just now, so this is not an answer that nothing exists. Try again later."
      : nameOnly
        ? `A board with this name exists, but nothing in its postings ties it to ${domain}, so it may be another company's.`
        : `No open posting tied to ${domain} was found on the boards checked.`;
    return { status: 404, body: { error: `${why} You are not charged.`, domain, checked }, results: 0, summary: unreadable ? "hiring/unreadable" : "hiring/none", words: domain };
  }
  const all = matched.flatMap(({ r, ev }) => r.postings.map((p) => ({ ...p, board: r.board, boardUrl: r.boardUrl, matchedBy: ev })))
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const top = all[0]!;
  const recent = all.slice(0, 5).map(({ title, url, publishedAt, board }) => ({ kind: "job post", title, url, publishedAt, board }));
  const days = Math.floor((now.getTime() - Date.parse(top.publishedAt)) / 86_400_000);
  return {
    status: 200, results: 1, summary: "hiring", words: domain,
    body: {
      domain, asOf: now.toISOString(),
      newest: { kind: "job post", title: top.title, url: top.url, publishedAt: top.publishedAt, board: top.board, boardUrl: top.boardUrl },
      summary: `Newest open job post tied to ${domain}: "${top.title}", published ${top.publishedAt.slice(0, 10)} (${days} day${days === 1 ? "" : "s"} ago) on ${top.board}.`,
      matchedBy: matched.map(({ r, ev }) => ({ board: r.board, evidence: ev })),
      openPostings: all.length, recent, checked,
      note: "Job posts only, read from the boards when you asked: Greenhouse, Lever and Ashby. A board is used only when its postings tie it to the domain (see matchedBy). Boards list open postings only, so a filled or closed posting is not seen. Funding rounds, leadership hires and tool adoption are not covered yet. Open newest.url to re-check.",
    },
  };
}
