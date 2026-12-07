import type { Posting, Source } from "../types.js";
import { getJson, matchesFilters, truncate } from "./text.js";

interface LeverPosting {
  id: string;
  text: string;
  hostedUrl: string;
  createdAt?: number;
  categories?: { location?: string };
  descriptionPlain?: string;
}

/** Lever public postings API (no auth). `company` is the site name: jobs.lever.co/<company> */
export const lever: Source = {
  name: "lever",
  kind: "board",
  coverage: "One company's Lever site per slug. Use only when you want specific companies.",
  async fetch(opts, fetchImpl = fetch) {
    if (!opts.company) throw new Error("lever needs a company site name");
    const url = `https://api.lever.co/v0/postings/${encodeURIComponent(opts.company)}?mode=json`;
    const body = await getJson<LeverPosting[]>(url, fetchImpl);
    return body
      .map(
        (j): Posting => ({
          id: `lever:${j.id}`,
          source: "lever",
          company: opts.company!,
          title: j.text,
          location: j.categories?.location ?? "Unknown",
          url: j.hostedUrl,
          postedAt: j.createdAt ? new Date(j.createdAt).toISOString() : undefined,
          description: truncate(j.descriptionPlain ?? ""),
        }),
      )
      .filter((p) => matchesFilters(p, opts))
      .slice(0, opts.limit);
  },
};
