import type { FetchOptions, Posting } from "../types.js";
import { htmlToText, matchesFilters, truncate } from "./text.js";

interface GreenhouseJob {
  id: number;
  title: string;
  absolute_url: string;
  updated_at?: string;
  location?: { name?: string };
  content?: string;
}

/**
 * Greenhouse public job board API (no auth).
 * `company` is the board token, e.g. https://boards.greenhouse.io/<token>
 */
export async function fetchGreenhouse(opts: FetchOptions, fetchImpl = fetch): Promise<Posting[]> {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(opts.company)}/jobs?content=true`;
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Greenhouse board "${opts.company}" returned HTTP ${res.status}`);
  const body = (await res.json()) as { jobs?: GreenhouseJob[] };

  return (body.jobs ?? [])
    .map(
      (j): Posting => ({
        id: `greenhouse:${j.id}`,
        source: "greenhouse",
        company: opts.company,
        title: j.title,
        location: j.location?.name ?? "Unknown",
        url: j.absolute_url,
        postedAt: j.updated_at,
        description: truncate(htmlToText(j.content ?? "")),
      }),
    )
    .filter((p) => matchesFilters(p, opts.keyword, opts.location))
    .slice(0, opts.limit);
}
