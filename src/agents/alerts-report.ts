import { searchAlerts } from "../alerts/gmail.js";
import { hasFullDescription, type AlertEmail } from "../alerts/parsers.js";
import { loadScores, readCv, saveScores } from "../storage.js";
import type { AlertSite, Posting, Result } from "../types.js";
import { runAgent as realRunAgent, type RunAgent } from "./run-agent.js";
import { scorePostings } from "./score.js";
import { Budget, BudgetError, fileTrace, supervise } from "./supervisor.js";

export interface ScoreAlertsRequest {
  emails: AlertEmail[];
  sites: AlertSite[];
  /** Lowest score that counts as a match. */
  minScore: number;
  budgetUsd: number;
  runName: string;
}

export interface ScoreAlertsReport {
  /** Every job found in the emails with a full description, by id. */
  postings: Map<string, Posting>;
  /** Every job scored, best first. */
  results: Result[];
  /** Results with score >= minScore. */
  matches: Result[];
  emailCount: number;
  /** Jobs whose score came from an earlier run, at no cost. */
  reused: number;
  /** Jobs left out because the email has no full description. */
  skipped: number;
  errors: string[];
  costUsd: number;
  traceFile: string;
  usedExampleCv: boolean;
}

/** The report is read by the candidate, in Hebrew. */
const REASONS_LANGUAGE =
  'Write the reasons in Hebrew, speaking to the candidate directly in the second person masculine singular ("יש לך", "אין לך", "הניסיון שלך"). ' +
  'Never write about the candidate in the third person ("הוא", "לו", "המועמד").';

/**
 * Turn alert emails into scored jobs: parse every job in them (no Orchestrator, no search: the alerts already follow
 * the user's saved searches), then score them in batches. Scores are kept in data/scores.json, so a job that shows up
 * again in another alert is not paid for twice.
 */
export async function scoreAlerts(
  req: ScoreAlertsRequest,
  { runAgent = realRunAgent, log = () => {}, retryDelayMs }: { runAgent?: RunAgent; log?: (line: string) => void; retryDelayMs?: number } = {},
): Promise<ScoreAlertsReport> {
  const found = await searchAlerts(
    { sites: req.sites, days: 1, maxEmails: req.emails.length, limit: Number.MAX_SAFE_INTEGER },
    async () => req.emails,
  );
  // searchAlerts also reports sites that sent nothing, which is normal for a short window.
  const errors = found.errors.filter((e) => !(req.sites as string[]).includes(e.source)).map((e) => `${e.source}: ${e.error}`);
  // Only the emails themselves: no job site is visited. A job without its full description is left out.
  const usable = found.postings.filter(hasFullDescription);
  const postings = new Map(usable.map((p) => [p.id, p]));

  const { text: cv, isExample } = await readCv();
  const budget = new Budget(req.budgetUsd);
  const trace = fileTrace(req.runName);
  const store = await loadScores();
  const scored = await scorePostings(usable, {
    run: supervise({ runAgent, budget, trace: trace.write, retryDelayMs }),
    cv,
    store,
    instructions: REASONS_LANGUAGE,
    log,
  });
  await saveScores(store);
  for (const e of scored.errors) {
    const text = e instanceof Error ? e.message : String(e);
    // Every batch after the limit reports the same budget error: show it once.
    if (!(e instanceof BudgetError && errors.includes(text))) errors.push(text);
  }
  return {
    postings,
    results: scored.results,
    matches: scored.results.filter((r) => r.score >= req.minScore),
    emailCount: req.emails.length,
    reused: scored.reused,
    skipped: found.postings.length - usable.length,
    errors,
    costUsd: budget.spentUsd,
    traceFile: trace.file,
    usedExampleCv: isExample,
  };
}
