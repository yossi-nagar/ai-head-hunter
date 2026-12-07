import type { FetchOptions, Posting } from "../types.js";
import { fetchGreenhouse } from "./greenhouse.js";
import { fetchLever } from "./lever.js";
import { fetchSample } from "./sample.js";

export type SourceName = Posting["source"];

export const SOURCES: Record<SourceName, (opts: FetchOptions) => Promise<Posting[]>> = {
  greenhouse: (o) => fetchGreenhouse(o),
  lever: (o) => fetchLever(o),
  sample: fetchSample,
};
