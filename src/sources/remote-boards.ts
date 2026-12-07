import type { Posting, Source } from "../types.js";
import { getJson, htmlToText, matchesFilters, truncate } from "./text.js";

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
          company: j.company ?? "Unknown",
          title: j.position!,
          location: j.location || "Worldwide",
          url: j.url ?? `https://remoteok.com/remote-jobs/${j.id}`,
          postedAt: j.epoch ? new Date(j.epoch * 1000).toISOString() : undefined,
          description: truncate(`${(j.tags ?? []).join(", ")}\n${htmlToText(j.description ?? "")}`),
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

export const himalayas: Source = {
  name: "himalayas",
  kind: "search",
  coverage: "Remote jobs from all employers (Himalayas.app). Free, no key.",
  async fetch(opts, fetchImpl = fetch) {
    const body = await getJson<{ jobs?: HimalayasJob[] }>("https://himalayas.app/jobs/api?limit=100", fetchImpl);
    return (body.jobs ?? [])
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
      .filter((p) => matchesFilters(p, opts))
      .slice(0, opts.limit);
  },
};
