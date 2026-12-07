import { readFile } from "node:fs/promises";
import path from "node:path";
import type { FetchOptions, Posting } from "../types.js";
import { dataDir } from "../storage.js";
import { matchesFilters } from "./text.js";

/** Offline postings from data/sample-postings.json — for demos, tests and evals. */
export async function fetchSample(opts: FetchOptions): Promise<Posting[]> {
  const raw = await readFile(path.join(dataDir(), "sample-postings.json"), "utf8");
  const all = JSON.parse(raw) as Omit<Posting, "source">[];
  return all
    .map((p): Posting => ({ ...p, source: "sample" }))
    .filter((p) => opts.company === "*" || p.company.toLowerCase() === opts.company.toLowerCase())
    .filter((p) => matchesFilters(p, opts.keyword, opts.location))
    .slice(0, opts.limit);
}
