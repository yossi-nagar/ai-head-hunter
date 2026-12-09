#!/usr/bin/env node
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { gmailUnavailable, watchAlertEmails, type WatchState } from "./alerts/gmail.js";
import type { AlertEmail } from "./alerts/parsers.js";
import { scoreAlerts } from "./agents/alerts-report.js";
import { reportRecipient, sendReport } from "./mailer.js";
import { parseNumber, parseSites } from "./report-args.js";
import { buildReport } from "./report-html.js";
import { dataDir, loadScores, saveScores } from "./storage.js";

const USAGE = `Usage: npm run watch -- [options]

Waits for new job-alert emails, scores their jobs at once, and emails you the ones that pass. Stop with Ctrl+C.

  --sites <list>         comma-separated sites to watch (default alljobs)
  --min-score <n>        lowest score that is emailed (default 75)
  --budget <usd>         spending limit per alert email, estimated (default 1)
  --daily-budget <usd>   spending limit per day, estimated (default 5)
  --catch-up <hours>     on the first start, also handle alerts from the last hours (default 0)`;

function parse() {
  const { values } = parseArgs({
    options: {
      sites: { type: "string", default: "alljobs" },
      "min-score": { type: "string", default: "75" },
      budget: { type: "string", default: "1" },
      "daily-budget": { type: "string", default: "5" },
      "catch-up": { type: "string", default: "0" },
    },
  });
  return {
    sites: parseSites(values.sites),
    minScore: parseNumber(values["min-score"], "min-score", 0, 100),
    budgetUsd: parseNumber(values.budget, "budget", 0.1, 20, false),
    dailyBudgetUsd: parseNumber(values["daily-budget"], "daily-budget", 0.1, 100, false),
    catchUpHours: parseNumber(values["catch-up"], "catch-up", 0, 24 * 7),
  };
}

let opts: ReturnType<typeof parse>;
try {
  opts = parse();
  const reason = gmailUnavailable();
  if (reason) throw new Error(reason);
} catch (e) {
  console.error(`${(e as Error).message}\n\n${USAGE}`);
  process.exit(2);
}

const log = (line: string) => console.log(`${new Date().toLocaleString("he-IL")}  ${line}`);
const stateFile = path.join(dataDir(), "watch-state.json");
const spent = { day: "", usd: 0 };

async function handle(emails: AlertEmail[]) {
  const today = new Date().toISOString().slice(0, 10);
  if (spent.day !== today) Object.assign(spent, { day: today, usd: 0 });
  const left = opts.dailyBudgetUsd - spent.usd;
  log(`${emails.length} new alert email(s): ${emails.map((e) => e.subject).join(" | ")}`);
  if (left < 0.1) return log(`Daily budget of $${opts.dailyBudgetUsd} reached: not scored. Run "npm run report" later.`);

  const run = await scoreAlerts(
    { emails, sites: opts.sites, minScore: opts.minScore, budgetUsd: Math.min(opts.budgetUsd, left), runName: "watch" },
    { log },
  );
  spent.usd += run.costUsd;
  for (const e of run.errors) log(`Error: ${e}`);

  // A job can come again in a later alert: email it once.
  const store = await loadScores();
  const fresh = run.matches.filter((m) => !store.get(m.postingId)?.notifiedAt);
  log(`${run.postings.size} jobs with a full description (${run.skipped} without, skipped), ${run.matches.length} scored ${opts.minScore}+, ${fresh.length} new. Cost $${run.costUsd.toFixed(2)} (today $${spent.usd.toFixed(2)}).`);
  for (const m of run.results) log(`  ${String(m.score).padStart(3)}  ${m.title} | ${m.company}`);
  if (!fresh.length) return;

  const to = await sendReport(
    buildReport({
      period: "התראה חדשה",
      matches: fresh,
      postings: run.postings,
      minScore: opts.minScore,
      emailCount: run.emailCount,
      scoredCount: run.postings.size,
      reused: run.reused,
    skipped: run.skipped,
      costUsd: run.costUsd,
      errors: run.errors,
      usedExampleCv: run.usedExampleCv,
    }),
  );
  const now = new Date().toISOString();
  for (const m of fresh) {
    const s = store.get(m.postingId);
    if (s) s.notifiedAt = now;
  }
  await saveScores(store);
  log(`Emailed ${fresh.length} job(s) to ${to}`);
}

async function loadState(): Promise<WatchState | undefined> {
  try {
    return JSON.parse(await readFile(stateFile, "utf8")) as WatchState;
  } catch {
    return undefined;
  }
}

const abort = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    log("Stopping...");
    abort.abort();
  });

log(`Reports go to ${reportRecipient()}. Minimum score ${opts.minScore}, at most $${opts.budgetUsd} per alert and $${opts.dailyBudgetUsd} per day.`);
await watchAlertEmails({
  sites: opts.sites,
  onEmails: handle,
  state: await loadState(),
  saveState: async (s) => {
    await mkdir(dataDir(), { recursive: true });
    await writeFile(stateFile, JSON.stringify(s));
  },
  catchUpHours: opts.catchUpHours,
  signal: abort.signal,
  log,
});
