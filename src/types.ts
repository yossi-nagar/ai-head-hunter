import { z } from "zod";

/** One job posting, normalized across all sources. */
export const PostingSchema = z.object({
  id: z.string().describe("Stable id, prefixed with the source, e.g. greenhouse:12345"),
  source: z.enum(["greenhouse", "lever", "sample"]),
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
});
export type Result = z.infer<typeof ResultSchema>;

export interface FetchOptions {
  company: string;
  keyword?: string;
  location?: string;
  limit: number;
}
