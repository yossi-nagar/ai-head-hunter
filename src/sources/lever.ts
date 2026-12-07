import type { FetchOptions, Posting } from "../types.js";
import { matchesFilters, truncate } from "./text.js";

interface LeverPosting {
  id: string;
  text: string;
  hostedUrl: string;
  createdAt?: number;
  categories?: { location?: string; team?: string; commitment?: string };
  descriptionPlain?: string;
  lists?: { text: string; content: string }[];
}

/**
 * Lever public postings API (no auth).
 * `company` is the site name, e.g. https://jobs.lever.co/<company>
 */
export async function fetchLever(opts: FetchOptions, fetchImpl = fetch): Promise<Posting[]> {
  const url = `https://api.lever.co/v0/postings/${encodeURIComponent(opts.company)}?mode=json`;
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Lever site "${opts.company}" returned HTTP ${res.status}`);
  const body = (await res.json()) as LeverPosting[];

  return body
    .map(
      (j): Posting => ({
        id: `lever:${j.id}`,
        source: "lever",
        company: opts.company,
        title: j.text,
        location: j.categories?.location ?? "Unknown",
        url: j.hostedUrl,
        postedAt: j.createdAt ? new Date(j.createdAt).toISOString() : undefined,
        description: truncate(j.descriptionPlain ?? ""),
      }),
    )
    .filter((p) => matchesFilters(p, opts.keyword, opts.location))
    .slice(0, opts.limit);
}
