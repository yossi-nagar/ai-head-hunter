import type { Posting, Source } from "../types.js";
import { getJson, htmlToText, matchesFilters, truncate } from "./text.js";

interface GreenhouseJob {
  id: number;
  title: string;
  absolute_url: string;
  updated_at?: string;
  location?: { name?: string };
  content?: string;
}

/** Greenhouse public job board API (no auth). `company` is the board token: boards.greenhouse.io/<token> */
export const greenhouse: Source = {
  name: "greenhouse",
  kind: "board",
  coverage: "One company's Greenhouse board per slug. Use only when you want specific companies.",
  async fetch(opts, fetchImpl = fetch) {
    if (!opts.company) throw new Error("greenhouse needs a company board token");
    const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(opts.company)}/jobs?content=true`;
    const body = await getJson<{ jobs?: GreenhouseJob[] }>(url, fetchImpl);
    return (body.jobs ?? [])
      .map(
        (j): Posting => ({
          id: `greenhouse:${j.id}`,
          source: "greenhouse",
          company: opts.company!,
          title: j.title,
          location: j.location?.name ?? "Unknown",
          url: j.absolute_url,
          postedAt: j.updated_at,
          description: truncate(htmlToText(j.content ?? "")),
        }),
      )
      .filter((p) => matchesFilters(p, opts))
      .slice(0, opts.limit);
  },
};
