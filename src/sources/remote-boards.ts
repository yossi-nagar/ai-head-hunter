import type { Posting, Source } from "../types.js";
import { fixMojibake, getJson, htmlToText, matchesFilters, truncate } from "./text.js";

// ---------------------------------------------------------------- Remotive
interface RemotiveJob {
  id: number;
  url: string;
  title: string;
  company_name: string;
  publication_date?: string;
  candidate_required_location?: string;
  description?: string;
}

export const remotive: Source = {
  name: "remotive",
  kind: "search",
  coverage: "Remote jobs from all employers (Remotive.com). Free, no key.",
  async fetch(opts, fetchImpl = fetch) {
    const params = new URLSearchParams({ limit: "200" });
    // Remotive's server-side search takes one phrase; we pass the first word and filter the rest locally.
    const first = opts.query?.split(/\s+/)[0];
    if (first) params.set("search", first);
    const body = await getJson<{ jobs?: RemotiveJob[] }>(`https://remotive.com/api/remote-jobs?${params}`, fetchImpl);
    return (body.jobs ?? [])
      .map(
        (j): Posting => ({
          id: `remotive:${j.id}`,
          source: "remotive",
          company: j.company_name,
          title: j.title,
          location: j.candidate_required_location ?? "Worldwide",
          url: j.url,
          postedAt: j.publication_date,
          description: truncate(htmlToText(j.description ?? "")),
        }),
      )
      .filter((p) => matchesFilters(p, opts))
      .slice(0, opts.limit);
  },
};

// ---------------------------------------------------------------- Remote OK
interface RemoteOkJob {
  id?: string;
  epoch?: number;
  company?: string;
  position?: string;
  tags?: string[];
  description?: string;
  location?: string;
  url?: string;
  legal?: string;
}

/** Remote OK terms: credit "Remote OK" and link back to the posting URL (we keep `url` pointing to remoteok.com). */
export const remoteok: Source = {
  name: "remoteok",
  kind: "search",
  coverage: "Remote jobs from all employers (Remote OK). Free, no key; credit Remote OK and link to its URL.",
  async fetch(opts, fetchImpl = fetch) {
    const body = await getJson<RemoteOkJob[]>("https://remoteok.com/api", fetchImpl);
    return body
      .filter((j) => !j.legal && j.id && j.position) // first element is the terms notice
      .map(
        (j): Posting => ({
          id: `remoteok:${j.id}`,
          source: "remoteok",
          company: fixMojibake(j.company ?? "Unknown"),
          title: fixMojibake(j.position!),
          location: j.location || "Worldwide",
          url: j.url ?? `https://remoteok.com/remote-jobs/${j.id}`,
          postedAt: j.epoch ? new Date(j.epoch * 1000).toISOString() : undefined,
          description: truncate(fixMojibake(`${(j.tags ?? []).join(", ")}\n${htmlToText(j.description ?? "")}`)),
        }),
      )
      .filter((p) => matchesFilters(p, opts))
      .slice(0, opts.limit);
  },
};

// ---------------------------------------------------------------- Himalayas
interface HimalayasJob {
  guid: string;
  title: string;
  companyName: string;
  excerpt?: string;
  description?: string;
  locationRestrictions?: string[];
  pubDate?: number;
  applicationLink: string;
  categories?: string[];
}

const ISRAELI_PLACE =
  /tel[ -]?aviv|jerusalem|haifa|herzl?iya|ramat gan|petah? tikva|netanya|ra'?anana|rehovot|rishon|holon|kfar saba|hod hasharon|be'?er sheva|yokneam|gush dan|[א-ת]/i;

/** Himalayas only accepts a country, and answers 400 to a city. Undefined means any country. */
export function himalayasCountry(location?: string): string | undefined {
  const place = location?.trim();
  if (!place || /^(remote|worldwide|anywhere|global)$/i.test(place)) return undefined;
  return ISRAELI_PLACE.test(place) ? "Israel" : place.split(",").pop()!.trim();
}

export const himalayas: Source = {
  name: "himalayas",
  kind: "search",
  coverage: "Remote jobs from all employers (Himalayas.app), searched server-side by keyword and country. Free, no key.",
  async fetch(opts, fetchImpl = fetch) {
    // Search endpoint: free-text `q` and `country` (names or ISO codes), paged with `page`.
    // `country` also keeps worldwide-friendly jobs unless exclude_worldwide is set.
    const base = new URLSearchParams({ sort: "recent" });
    if (opts.query) base.set("q", opts.query);
    const country = himalayasCountry(opts.location);
    if (country) base.set("country", country);

    const jobs: HimalayasJob[] = [];
    for (let page = 1; page <= 3 && jobs.length < opts.limit * 2; page++) {
      base.set("page", String(page));
      const body = await getJson<{ jobs?: HimalayasJob[] }>(`https://himalayas.app/jobs/api/search?${base}`, fetchImpl).catch((e: Error) => {
        if (country && /HTTP 400/.test(e.message)) throw new Error(`HTTP 400 from Himalayas: "${country}" may not be a country. Use a country, e.g. 'Israel'.`);
        throw e;
      });
      if (!body.jobs?.length) break;
      jobs.push(...body.jobs);
    }
    return jobs
      .map(
        (j): Posting => ({
          id: `himalayas:${j.guid}`,
          source: "himalayas",
          company: j.companyName,
          title: j.title,
          location: j.locationRestrictions?.length ? j.locationRestrictions.join(", ") : "Worldwide",
          url: j.applicationLink,
          postedAt: j.pubDate ? new Date(j.pubDate * 1000).toISOString() : undefined,
          description: truncate(htmlToText(j.description ?? j.excerpt ?? "")),
        }),
      )
      // Location was filtered by the API (it understands "Israel" inside long country lists);
      // keyword is re-checked locally because the API's free-text match is fuzzier than ours.
      .filter((p) => matchesFilters(p, { query: opts.query, postedWithinDays: opts.postedWithinDays }))
      .slice(0, opts.limit);
  },
};
