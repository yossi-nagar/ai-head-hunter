import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { dataDir } from "../storage.js";
import { AgentError, type AgentRun, type AgentSpec, type RunAgent } from "./run-agent.js";

export class BudgetError extends Error {}

/** An agent is not started with less than this left. */
const MIN_SLICE_USD = 0.05;

/**
 * One spending limit shared by agents that run in parallel. Each agent reserves its maximum up front, so
 * together they stay within the limit (the SDK can overshoot an agent's own cap by its last request).
 */
export class Budget {
  spentUsd = 0;
  private reserved = 0;
  private active = 0;
  private waiting: (() => void)[] = [];

  constructor(readonly limitUsd: number) {}

  /** Reserve up to `maxUsd`. Waits while running agents may still free some budget. */
  async reserve(maxUsd: number): Promise<number> {
    for (;;) {
      const slice = Math.min(maxUsd, this.limitUsd - this.spentUsd - this.reserved);
      if (slice >= MIN_SLICE_USD) {
        this.reserved += slice;
        this.active++;
        return slice;
      }
      if (!this.active) throw new BudgetError(`budget of $${this.limitUsd.toFixed(2)} reached, remaining steps skipped`);
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
  }

  settle(slice: number, costUsd: number) {
    this.spentUsd += costUsd;
    this.reserved -= slice;
    this.active--;
    for (const wake of this.waiting.splice(0)) wake();
  }
}

/** One line per agent attempt. Holds no CV, posting or pitch text. */
export interface TraceEvent {
  agent: string;
  attempt: number;
  startedAt: string;
  durationMs: number;
  status: "ok" | "error";
  /** Missing when the agent died before reporting its cost. */
  costUsd?: number;
  turns?: number;
  inputTokens?: number;
  outputTokens?: number;
  error?: string;
}

/** Appends to data/traces/<run>.jsonl as the run goes, so a crashed run still leaves a trace. */
export function fileTrace(runName: string): { file: string; write: (e: TraceEvent) => Promise<void> } {
  const safe = runName.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 60) || "run";
  const file = path.join(dataDir(), "traces", `${new Date().toISOString().replace(/[:.]/g, "-")}_${safe}.jsonl`);
  return {
    file,
    write: async (e) => {
      await mkdir(path.dirname(file), { recursive: true });
      await appendFile(file, JSON.stringify(e) + "\n");
    },
  };
}

export interface SupervisorOptions {
  runAgent: RunAgent;
  budget: Budget;
  trace: (e: TraceEvent) => Promise<void>;
  /** Extra attempts after a temporary failure. The SDK already retries single API requests. */
  retries?: number;
  retryDelayMs?: number;
}

/** Wrap runAgent with the shared budget, retries and tracing. */
export function supervise({ runAgent, budget, trace, retries = 1, retryDelayMs = 2000 }: SupervisorOptions) {
  return async <T>(spec: AgentSpec<T>): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      const slice = await budget.reserve(spec.maxBudgetUsd);
      const started = Date.now();
      let run: AgentRun<T> | undefined;
      let error: unknown;
      try {
        run = await runAgent({ ...spec, maxBudgetUsd: slice });
      } catch (e) {
        error = e;
      }
      const failed = error instanceof AgentError ? error : undefined;
      const costUsd = run?.costUsd ?? failed?.costUsd;
      // Unknown cost counts as the whole slice, so the limit still holds.
      budget.settle(slice, costUsd ?? slice);
      await trace({
        agent: spec.name,
        attempt,
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        status: run ? "ok" : "error",
        costUsd,
        turns: run?.turns,
        inputTokens: run?.inputTokens,
        outputTokens: run?.outputTokens,
        // Codes only: full messages can quote model output, which can quote the CV.
        error: run ? undefined : (failed?.code ?? "unexpected"),
      }).catch(() => undefined); // a full disk must not fail the hunt
      if (run) return run.output;
      if (!failed?.retryable || attempt > retries) throw error;
      await sleep(retryDelayMs * attempt);
    }
  };
}
