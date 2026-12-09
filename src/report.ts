#!/usr/bin/env node
import { parseArgs } from "node:util";
import { fetchRecentAlertEmails, gmailUnavailable } from "./alerts/gmail.js";
import { scoreAlerts } from "./agents/alerts-report.js";
import { sendReport } from "./mailer.js";
import { buildReport } from "./report-html.js";
import { saveReport } from "./storage.js";
import { parseNumber, parseSites } from "./report-args.js";
import { ALERT_SITES } from "./types.js";

const USAGE = `Usage: npm run report -- [options]

Scores every job in your job-alert emails from the last hours and reports the good matches.

  --hours <n>      how far back to read alerts (default 24)
  --min-score <n>  lowest score in the report (default 75)
  --sites <list>   comma-separated: ${ALERT_SITES.join(",")} (default all)
  --budget <usd>   spending limit, estimated (default 3)
  --email          also email the report to REPORT_TO, or to yourself`;

function parse() {
  const { values } = parseArgs({
    options: {
      hours: { type: "string", default: "24" },
      "min-score": { type: "string", default: "75" },
      sites: { type: "string", default: ALERT_SITES.join(",") },
      budget: { type: "string", default: "3" },
      email: { type: "boolean", default: false },
    },
  });
  return {
    hours: parseNumber(values.hours, "hours", 1, 24 * 30),
    minScore: parseNumber(values["min-score"], "min-score", 0, 100),
    sites: parseSites(values.sites),
    budgetUsd: parseNumber(values.budget, "budget", 0.1, 100, false),
    email: values.email,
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

try {
  console.error(`Reading alert emails from the last ${opts.hours} hours...`);
  const emails = await fetchRecentAlertEmails(opts.sites, opts.hours);
  const run = await scoreAlerts(
    { emails, sites: opts.sites, minScore: opts.minScore, budgetUsd: opts.budgetUsd, runName: "report" },
    { log: (line) => console.error(line) },
  );
  const report = buildReport({
    period: opts.hours === 24 ? "24 השעות האחרונות" : `${opts.hours} השעות האחרונות`,
    matches: run.matches,
    postings: run.postings,
    minScore: opts.minScore,
    emailCount: run.emailCount,
    scoredCount: run.postings.size,
    reused: run.reused,
    skipped: run.skipped,
    costUsd: run.costUsd,
    errors: run.errors,
    usedExampleCv: run.usedExampleCv,
  });
  console.log(report.text);
  const file = await saveReport("report", report.html);
  console.log(`\nReport: ${file}\nTrace: ${run.traceFile}`);
  if (opts.email) console.log(`Emailed to ${await sendReport(report)}`);
} catch (e) {
  console.error(`Report failed: ${(e as Error).message}`);
  process.exitCode = 1;
}
