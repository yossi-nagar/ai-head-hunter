/** Strip HTML (including entity-escaped HTML, as Greenhouse returns) to plain text. */
export function htmlToText(input: string): string {
  const unescaped = input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
  return unescaped
    .replace(/<(br|\/p|\/li|\/h\d)[^>]*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

export const MAX_DESCRIPTION_CHARS = 2500;

export function truncate(text: string, max = MAX_DESCRIPTION_CHARS): string {
  return text.length <= max ? text : text.slice(0, max) + " …[truncated]";
}

export function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Case-insensitive whole-word match; keeps symbols like "node.js" or "c#" literal. */
export function wordRegex(word: string): RegExp {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu");
}

/**
 * Repair UTF-8 text that was decoded as Latin-1 somewhere upstream ("Ã©", "Â ", "â€™").
 * Only applied when the round-trip produces clean text.
 */
export function fixMojibake(s: string): string {
  if (!/[ÂÃâ][\u0080-¿]/.test(s)) return s;
  const repaired = Buffer.from(s, "latin1").toString("utf8");
  return repaired.includes("�") ? s.replace(/Â(?=\s)/g, "") : repaired;
}

/** Locations on remote boards that mean "anyone can apply". */
const GLOBAL_LOCATIONS = /worldwide|anywhere|global|^remote$|^$/i;

/**
 * Shared client-side filters. Keyword: all words must appear in title or description.
 * Location: substring match, but worldwide/anywhere postings always pass.
 * Date: dropped only when the posting has a date and it is too old.
 */
export function matchesFilters(
  p: { title: string; description: string; location: string; postedAt?: string },
  opts: { query?: string; location?: string; postedWithinDays?: number },
): boolean {
  if (opts.query) {
    const hay = `${p.title} ${p.description}`;
    // Whole words only: "react" must not match "proactive" or "reactive".
    if (!queryWords(opts.query).every((w) => wordRegex(w).test(hay))) return false;
  }
  if (opts.location) {
    const loc = p.location.trim();
    if (!loc.toLowerCase().includes(opts.location.toLowerCase()) && !GLOBAL_LOCATIONS.test(loc)) return false;
  }
  if (opts.postedWithinDays && p.postedAt) {
    const ageDays = (Date.now() - new Date(p.postedAt).getTime()) / 86_400_000;
    if (Number.isFinite(ageDays) && ageDays > opts.postedWithinDays) return false;
  }
  return true;
}

export async function getJson<T>(url: string, fetchImpl: typeof fetch, init?: RequestInit): Promise<T> {
  const res = await fetchImpl(url, {
    ...init,
    headers: { "User-Agent": "ai-head-hunter (github.com/yossi-nagar/ai-head-hunter)", ...init?.headers },
    signal: init?.signal ?? AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return (await res.json()) as T;
}
