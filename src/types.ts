import { z } from "zod";

/** Sources fetched over HTTP by fetch_postings. */
export const SOURCE_NAMES = ["jsearch", "remotive", "remoteok", "himalayas", "greenhouse", "lever", "sample"] as const;
export type SourceName = (typeof SOURCE_NAMES)[number];

/** Job sites read from job-alert emails in Gmail by fetch_job_alerts. */
export const ALERT_SITES = ["linkedin", "alljobs", "gotfriends"] as const;
export type AlertSite = (typeof ALERT_SITES)[number];

/** One job posting, normalized across all sources. */
export const PostingSchema = z.object({
  id: z.string().describe("Stable id, prefixed with the source, e.g. remotive:12345"),
  source: z.enum([...SOURCE_NAMES, ...ALERT_SITES]),
  company: z.string(),
  title: z.string(),
  location: z.string(),
  url: z.string(),
  postedAt: z.string().optional().describe("ISO date if the source provides it"),
  description: z.string().describe("Plain text, truncated to keep token usage down"),
});
export type Posting = z.infer<typeof PostingSchema>;

/** What the Matcher / Tailor agents produce for one posting. */
export const ResultSchema = z.object({
  postingId: z.string(),
  title: z.string(),
  company: z.string(),
  url: z.string().optional(),
  score: z.number().min(0).max(100).describe("Fit score 0-100"),
  reasons: z.array(z.string()).describe("Short bullet reasons for the score"),
  pitch: z.string().optional().describe("Tailored CV summary / cover note, if written"),
  review: z
    .object({ approved: z.boolean(), issues: z.array(z.string()) })
    .optional()
    .describe("The Reviewer's last verdict on the pitch. Missing if the pitch was not reviewed"),
});
export type Result = z.infer<typeof ResultSchema>;

export interface SearchOptions {
  /** Keywords, e.g. "react typescript". All words must match (title or description). */
  query?: string;
  /** e.g. "Israel", "Tel Aviv", "Remote". */
  location?: string;
  /** Only postings newer than this many days (when the source gives a date). */
  postedWithinDays?: number;
  /** Max postings this source may return. */
  limit: number;
  /** Only for company-board sources (greenhouse, lever). */
  company?: string;
}

/** A job source. Search sources cover every employer; board sources need a company slug. */
export interface Source {
  name: SourceName;
  kind: "search" | "board" | "offline";
  /** Shown in tool output so the agent/user knows what each source covers. */
  coverage: string;
  /** Searched only when named in `sources`, never by default. */
  optIn?: boolean;
  /** Returns a reason string if the source can't be used right now (e.g. missing API key). */
  unavailable?: () => string | undefined;
  fetch: (opts: SearchOptions, fetchImpl?: typeof fetch) => Promise<Posting[]>;
}
