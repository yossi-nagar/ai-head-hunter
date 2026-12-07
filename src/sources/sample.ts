import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Posting, Source } from "../types.js";
import { dataDir } from "../storage.js";
import { matchesFilters } from "./text.js";

/** Offline postings from data/sample-postings.json — for demos, tests and evals. */
export const sample: Source = {
  name: "sample",
  kind: "offline",
  coverage: "8 fictional postings for offline demos and evals.",
  async fetch(opts) {
    const raw = await readFile(path.join(dataDir(), "sample-postings.json"), "utf8");
    const all = JSON.parse(raw) as Omit<Posting, "source">[];
    return all
      .map((p): Posting => ({ ...p, source: "sample" }))
      .filter((p) => !opts.company || p.company.toLowerCase() === opts.company.toLowerCase())
      .filter((p) => matchesFilters(p, { query: opts.query, location: opts.location }))
      .slice(0, opts.limit);
  },
};
