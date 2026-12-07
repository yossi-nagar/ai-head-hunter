import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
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
