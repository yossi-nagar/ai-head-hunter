import type { Posting, Source } from "../types.js";
import { getJson, truncate } from "./text.js";

interface JSearchJob {
  job_id: string;
  job_title: string;
  employer_name?: string;
  job_publisher?: string;
  job_apply_link?: string;
  job_description?: string;
  job_city?: string | null;
  job_country?: string | null;
  job_is_remote?: boolean;
  job_posted_at_datetime_utc?: string | null;
}

function datePosted(days?: number): string {
  if (!days) return "all";
  if (days <= 1) return "today";
  if (days <= 3) return "3days";
  if (days <= 7) return "week";
  if (days <= 31) return "month";
  return "all";
}

/**
 * JSearch (RapidAPI): Google for Jobs results — LinkedIn, Indeed, Glassdoor, company sites, any country.
 * The only source here with good coverage of non-remote jobs in Israel. Needs RAPIDAPI_KEY (free tier available).
 */
export const jsearch: Source = {
  name: "jsearch",
  kind: "search",
  // Paid API with worldwide results: only when asked for by name.
  optIn: true,
  coverage: "All employers, any country (LinkedIn, Indeed, Glassdoor, company sites via Google for Jobs). Needs RAPIDAPI_KEY.",
  unavailable: () => (process.env.RAPIDAPI_KEY ? undefined : "RAPIDAPI_KEY is not set"),
  async fetch(opts, fetchImpl = fetch) {
    const q = [opts.query || "software engineer", opts.location ? `in ${opts.location}` : ""].join(" ").trim();
    const params = new URLSearchParams({
      query: q,
      page: "1",
      num_pages: String(Math.min(3, Math.ceil(opts.limit / 10))),
      date_posted: datePosted(opts.postedWithinDays),
    });
    const body = await getJson<{ data?: JSearchJob[] }>(`https://jsearch.p.rapidapi.com/search?${params}`, fetchImpl, {
      headers: { "X-RapidAPI-Key": process.env.RAPIDAPI_KEY!, "X-RapidAPI-Host": "jsearch.p.rapidapi.com" },
    }).catch((e: Error) => {
      if (/HTTP 403/.test(e.message))
        throw new Error("HTTP 403 from JSearch: the key is not subscribed to the JSearch API. On rapidapi.com open JSearch → Pricing → subscribe to the Basic (free) plan.");
      if (/HTTP 429/.test(e.message)) throw new Error("HTTP 429 from JSearch: monthly free quota used up.");
      throw e;
    });
    return (body.data ?? [])
      .map(
        (j): Posting => ({
          id: `jsearch:${j.job_id}`,
          source: "jsearch",
          company: j.employer_name ?? "Unknown",
          title: j.job_title,
          location:
            [j.job_city, j.job_country].filter(Boolean).join(", ") + (j.job_is_remote ? " (Remote)" : "") || "Unknown",
          url: j.job_apply_link ?? "",
          postedAt: j.job_posted_at_datetime_utc ?? undefined,
          description: truncate(j.job_description ?? ""),
        }),
      )
      .slice(0, opts.limit);
    // No client-side keyword/location filter: JSearch already searched for them, and its
    // location strings ("Tel Aviv-Yafo, IL") would not substring-match "Israel".
  },
};

