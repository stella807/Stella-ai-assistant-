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
export interface BoardRead { board: Board; slug: string; boardUrl: string; status: "found" | "no board" | "unreadable"; postings: Posting[] }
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
const clean = (s: unknown) => (typeof s === "string" ? s : "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

function boardSource(board: Board, slug: string): { api: string; boardUrl: string; parse: (data: unknown) => Posting[] | null } {
  const s = encodeURIComponent(slug);
  if (board === "Greenhouse") return {
    api: `https://boards-api.greenhouse.io/v1/boards/${s}/jobs`,
    boardUrl: `https://boards.greenhouse.io/${s}`,
    // first_published is when the posting went up; updated_at changes on every edit, so it is not a publish date.
    parse: (d) => Array.isArray((d as { jobs?: unknown }).jobs)
      ? (d as { jobs: Record<string, unknown>[] }).jobs.flatMap((j) => { const at = iso(j.first_published); return at && typeof j.absolute_url === "string" ? [{ title: clean(j.title), url: j.absolute_url, publishedAt: at, text: "" }] : []; })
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
    if (res.status === 404) read = { ...base, status: "no board", postings: [] };
    else if (!res.ok) read = { ...base, status: "unreadable", postings: [] };
    else {
      const postings = src.parse(await res.json());
      read = postings ? { ...base, status: "found", postings } : { ...base, status: "unreadable", postings: [] };
    }
  } catch {
    read = { ...base, status: "unreadable", postings: [] };
  } finally { clearTimeout(timer); }
  // An unreadable board is not cached: the next call tries again.
  if (read.status !== "unreadable") {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(key, { at: now.getTime(), read });
  }
  return read;
}

const hostOf = (url: string) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };

/** How the postings tie this board to the domain, or null when nothing in them does. */
export function evidenceFor(domain: string, postings: Posting[]): string | null {
  const onDomain = postings.find((p) => { const h = hostOf(p.url); return h === domain || h.endsWith(`.${domain}`); });
  if (onDomain) return `a posting's link is on ${domain} (${onDomain.url})`;
  const re = new RegExp(`(^|[^a-z0-9.-])(www\\.)?${domain.replace(/\./g, "\\.")}($|[^a-z0-9-])`, "i");
  const named = postings.find((p) => re.test(p.text));
  if (named) return `a posting's text names ${domain} (${named.url})`;
  return null;
}

export interface HiringAnswer { status: 200 | 400 | 404; body: Record<string, unknown>; results: number; summary: string; words?: string }

export async function hiringCheck(input: string, now: Date): Promise<HiringAnswer> {
  const domain = normalizeDomain(input);
  if (!domain) return { status: 400, body: { error: "Give domain: a company's web domain, such as stripe.com." }, results: 0, summary: "hiring/invalid" };
  const boards: Board[] = ["Greenhouse", "Lever", "Ashby"];
  const reads = await Promise.all(slugsFor(domain).flatMap((slug) => boards.map((b) => readBoard(b, slug, now))));
  const checked = reads.map((r) => ({ board: r.board, url: r.boardUrl, status: r.status, ...(r.status === "found" ? { openPostings: r.postings.length } : {}) }));
  const matched = reads.flatMap((r) => { const ev = r.status === "found" ? evidenceFor(domain, r.postings) : null; return ev ? [{ r, ev }] : []; });
  const unreadable = reads.some((r) => r.status === "unreadable");
  const nameOnly = reads.some((r) => r.status === "found" && r.postings.length > 0 && !evidenceFor(domain, r.postings));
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
