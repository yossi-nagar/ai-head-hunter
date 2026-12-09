import type { Posting, SearchOptions, Source, SourceName } from "../types.js";
import { greenhouse } from "./greenhouse.js";
import { jsearch } from "./jsearch.js";
import { lever } from "./lever.js";
import { himalayas, remoteok, remotive } from "./remote-boards.js";
import { sample } from "./sample.js";

export const SOURCES: Record<SourceName, Source> = { jsearch, remotive, remoteok, himalayas, greenhouse, lever, sample };

/** Default when the caller names no sources: every free search source that is usable right now. JSearch must be named. */
export function defaultSources(): SourceName[] {
  return Object.values(SOURCES)
    .filter((s) => s.kind === "search" && !s.optIn && !s.unavailable?.())
    .map((s) => s.name);
}

/** Same company + title, ignoring case and punctuation. Keeps letters of every script (Hebrew!) and the + and # of C++ / C#. */
export const dedupeKey = (p: Pick<Posting, "company" | "title">) =>
  [p.company, p.title].map((s) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}+#]+/gu, " ").trim()).join("|");

export interface SearchRequest extends Omit<SearchOptions, "company"> {
  sources?: SourceName[];
  companies?: string[];
}

export interface SearchResponse {
  postings: Posting[];
  errors: { source: string; error: string }[];
  skipped: { source: string; reason: string }[];
  stats: { source: string; count: number }[];
}

/**
 * Fan out to all requested sources in parallel, tolerate partial failure, and de-duplicate
 * the same job seen on several boards (same company + title).
 */
export async function searchAll(req: SearchRequest, fetchImpl?: typeof fetch): Promise<SearchResponse> {
  const companies = req.companies?.filter(Boolean) ?? [];
  // Companies given and no sources named → the user means company boards.
  const names = req.sources?.length ? req.sources : companies.length ? (["greenhouse", "lever"] as SourceName[]) : defaultSources();

  type Job = { label: string; run: () => Promise<Posting[]> };
  const jobs: Job[] = [];
  const skipped: SearchResponse["skipped"] = [];
  const base: SearchOptions = { query: req.query, location: req.location, postedWithinDays: req.postedWithinDays, limit: req.limit };

  for (const name of names) {
    const src = SOURCES[name];
    const reason = src.unavailable?.();
    if (reason) {
      skipped.push({ source: name, reason });
    } else if (src.kind === "board") {
      if (!companies.length) skipped.push({ source: name, reason: "needs `companies`" });
      for (const company of companies)
        jobs.push({ label: `${name}:${company}`, run: () => src.fetch({ ...base, company }, fetchImpl) });
    } else {
      jobs.push({ label: name, run: () => src.fetch(base, fetchImpl) });
    }
  }

  const settled = await Promise.allSettled(jobs.map((j) => j.run()));
  const errors: SearchResponse["errors"] = [];
  const stats: SearchResponse["stats"] = [];
  const seen = new Set<string>();
  const postings: Posting[] = [];

  settled.forEach((r, i) => {
    const label = jobs[i]!.label;
    if (r.status === "rejected") {
      errors.push({ source: label, error: String(r.reason?.message ?? r.reason) });
      return;
    }
    stats.push({ source: label, count: r.value.length });
    for (const p of r.value) {
      const key = dedupeKey(p);
      if (seen.has(key)) continue;
      seen.add(key);
      postings.push(p);
    }
  });

  postings.sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""));
  return { postings, errors, skipped, stats };
}
