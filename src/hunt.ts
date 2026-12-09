#!/usr/bin/env node
import { parseArgs } from "node:util";
import { runHunt } from "./agents/hunt.js";

const USAGE = `Usage: npm run hunt -- "<what you are looking for>" [options]

  --max <n>        postings to score (default 10)
  --pitches <n>    pitches to write for the best matches (default 3)
  --min-score <n>  lowest score that gets a pitch (default 70)
  --budget <usd>   spending limit for the run, estimated (default 3)
  --name <label>   name of the saved run (default "hunt")
  --web            also search remote job boards abroad (off by default: your job alerts cover Israel)
  --sample         offline demo with fictional postings`;

function parse() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      max: { type: "string", default: "10" },
      pitches: { type: "string", default: "3" },
      "min-score": { type: "string", default: "70" },
      budget: { type: "string", default: "3" },
      name: { type: "string" },
      sample: { type: "boolean", default: false },
      web: { type: "boolean", default: false },
    },
  });
  const int = (flag: "max" | "pitches" | "min-score", min: number, max: number) => {
    const n = Number(values[flag]);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${flag} must be a whole number from ${min} to ${max}`);
    return n;
  };
  const budgetUsd = Number(values.budget);
  if (!(budgetUsd >= 0.1 && budgetUsd <= 100)) throw new Error("--budget must be a number from 0.1 to 100");
  const goal = positionals.join(" ").trim();
  if (!goal) throw new Error("Say what you are looking for.");
  return {
    goal,
    maxMatches: int("max", 1, 50),
    maxPitches: int("pitches", 0, 20),
    minScore: int("min-score", 0, 100),
    budgetUsd,
    runName: values.name,
    sample: values.sample,
    web: values.web,
  };
}

let req: ReturnType<typeof parse>;
try {
  req = parse();
} catch (e) {
  console.error(`${(e as Error).message}\n\n${USAGE}`);
  process.exit(2);
}

try {
  const report = await runHunt(req, { log: (line) => console.error(line) });
  if (report.usedExampleCv) console.log("Note: this used the example CV. Add yours as data/cv.md.\n");
  for (const r of report.results) {
    console.log(`${String(r.score).padStart(3)}  ${r.title} | ${r.company}\n     ${r.url ?? ""}`);
    for (const reason of r.reasons) console.log(`     - ${reason}`);
    if (!r.pitch) continue;
    console.log(`\n${r.pitch}\n`);
    if (!r.review) console.log("     NOT REVIEWED: check this pitch yourself.\n");
    else if (!r.review.approved) console.log(`     REVIEWER STILL HAS ISSUES:\n${r.review.issues.map((i) => `     - ${i}`).join("\n")}\n`);
  }
  console.log(`\nSearch: ${report.searchNotes}`);
  for (const e of report.errors) console.log(`Error: ${e}`);
  console.log(`Estimated cost: $${report.costUsd.toFixed(2)} of $${req.budgetUsd.toFixed(2)}\nTrace: ${report.traceFile}${report.file ? `\nSaved: ${report.file}` : ""}`);
} catch (e) {
  console.error(`Hunt failed: ${(e as Error).message}`);
  process.exitCode = 1;
}
