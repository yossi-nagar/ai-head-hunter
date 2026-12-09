import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Result } from "./types.js";

/** data/ folder: DATA_DIR env var, or <repo>/data next to src/ or dist/. */
export function dataDir(): string {
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "data");
}

/** Your CV: data/cv.md if present, else the example so the server still works out of the box. */
export async function readCv(): Promise<{ text: string; isExample: boolean }> {
  try {
    return { text: await readFile(path.join(dataDir(), "cv.md"), "utf8"), isExample: false };
  } catch {
    return { text: await readFile(path.join(dataDir(), "cv.example.md"), "utf8"), isExample: true };
  }
}

const resultsDir = () => path.join(dataDir(), "results");

export async function saveResults(runName: string, results: Result[]): Promise<string> {
  await mkdir(resultsDir(), { recursive: true });
  const safe = runName.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 60) || "run";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(resultsDir(), `${stamp}_${safe}.json`);
  const sorted = [...results].sort((a, b) => b.score - a.score);
  await writeFile(file, JSON.stringify({ runName, savedAt: new Date().toISOString(), results: sorted }, null, 2));
  return file;
}

/** A score kept so the same job is not scored (and paid for) again. */
export interface StoredScore {
  score: number;
  reasons: string[];
  scoredAt: string;
  /** Hash of the CV it was scored against: a new CV means new scores. */
  cv: string;
  /** When a watch alert about this job was sent, so it is sent once. */
  notifiedAt?: string;
}

const scoresFile = () => path.join(dataDir(), "scores.json");
/** Scores older than this are forgotten. Job alerts rarely repeat a job after that long. */
const KEEP_SCORES_DAYS = 30;

/** Raise when scoring changes enough that old scores should go. Scores are kept per CV and per this version. */
export const SCORING_VERSION = 3;
export const cvHash = (cv: string) => createHash("sha256").update(`v${SCORING_VERSION}\n${cv}`).digest("hex").slice(0, 16);

export async function loadScores(): Promise<Map<string, StoredScore>> {
  try {
    return new Map(Object.entries(JSON.parse(await readFile(scoresFile(), "utf8")) as Record<string, StoredScore>));
  } catch {
    return new Map();
  }
}

/** Merges into the file, so the watcher and a report running at the same time keep each other's scores. */
export async function saveScores(scores: Map<string, StoredScore>): Promise<void> {
  const cutoff = new Date(Date.now() - KEEP_SCORES_DAYS * 86_400_000).toISOString();
  const merged = await loadScores();
  for (const [id, s] of scores) {
    const old = merged.get(id);
    merged.set(id, { ...s, notifiedAt: s.notifiedAt ?? old?.notifiedAt });
  }
  const kept = [...merged].filter(([, s]) => s.scoredAt >= cutoff);
  await mkdir(dataDir(), { recursive: true });
  // Write then rename, so a crash never leaves half a file.
  const tmp = `${scoresFile()}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(Object.fromEntries(kept), null, 1));
  await rename(tmp, scoresFile());
}

/** Save an HTML report in data/reports/ and return its path. */
export async function saveReport(name: string, html: string): Promise<string> {
  const dir = path.join(dataDir(), "reports");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}_${name.replace(/[^a-zA-Z0-9_-]+/g, "-")}.html`);
  await writeFile(file, html);
  return file;
}

export async function listResults(): Promise<{ file: string; runName: string; count: number; top?: Result }[]> {
  let files: string[];
  try {
    files = (await readdir(resultsDir())).filter((f) => f.endsWith(".json")).sort().reverse();
  } catch {
    return [];
  }
  return Promise.all(
    files.map(async (file) => {
      const data = JSON.parse(await readFile(path.join(resultsDir(), file), "utf8")) as {
        runName: string;
        results: Result[];
      };
      return { file, runName: data.runName, count: data.results.length, top: data.results[0] };
    }),
  );
}
