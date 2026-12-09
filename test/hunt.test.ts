import { cp, mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { mapLimit, runHunt } from "../src/agents/hunt.js";
import { AgentError, type AgentSpec, type RunAgent } from "../src/agents/run-agent.js";
import { Budget, BudgetError, supervise, type TraceEvent } from "../src/agents/supervisor.js";
import { z } from "zod";

beforeAll(async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "ahh-"));
  for (const f of ["sample-postings.json", "cv.example.md"]) await cp(path.resolve("data", f), path.join(tmp, f));
  process.env.DATA_DIR = tmp;
});

const req = { goal: "any", maxMatches: 3, maxPitches: 1, minScore: 70, budgetUsd: 3, sample: true };

/** Fake agents. The orchestrator really calls the MCP server it was given; `scores` go to the matchers in order. */
function fakeAgents(scores: (number | Error)[], pick = (ids: string[]) => ids, reviews: (string[] | Error)[] = []) {
  const specs: AgentSpec<unknown>[] = [];
  const run = async (spec: AgentSpec<unknown>) => {
    specs.push(spec);
    let output: unknown = { pitch: "Hire me" };
    if (spec.name === "orchestrator") {
      const server = spec.mcpServers!.jobs as unknown as { instance: { connect(t: InMemoryTransport): Promise<void> } };
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.instance.connect(b);
      const client = new Client({ name: "fake", version: "0" });
      await client.connect(a);
      const res = await client.callTool({ name: "fetch_postings", arguments: { sources: ["sample"] } });
      const found = (res.structuredContent as { postings: { id: string }[] }).postings.map((p) => p.id);
      output = { postingIds: pick(found), notes: "ok" };
    } else if (spec.name.startsWith("matcher")) {
      const score = scores.shift()!;
      if (score instanceof Error) throw score;
      output = { score, reasons: ["r"] };
    } else if (spec.name.startsWith("reviewer")) {
      const issues = reviews.shift() ?? [];
      if (issues instanceof Error) throw issues;
      output = { approved: !issues.length, issues };
    }
    return { output: spec.output.parse(output), costUsd: 0.01 };
  };
  return { specs, runAgent: run as RunAgent };
}

describe("runHunt", () => {
  it("scores the shortlist, pitches only the best match and saves the run", async () => {
    const { specs, runAgent } = fakeAgents([60, 90, 80]);
    const report = await runHunt(req, { runAgent });
    expect(report.results.map((r) => [r.score, r.pitch])).toEqual([[90, "Hire me"], [80, undefined], [60, undefined]]);
    expect(specs.map((s) => s.name.split(" ")[0])).toEqual(["orchestrator", "matcher", "matcher", "matcher", "tailor", "reviewer"]);
    expect(report.results[0]!.review).toEqual({ approved: true, issues: [] });
    expect(report.costUsd).toBeCloseTo(0.06);
    const trace = (await readFile(report.traceFile, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as TraceEvent);
    expect(trace).toHaveLength(6);
    expect(trace[0]).toMatchObject({ agent: "orchestrator", attempt: 1, status: "ok", costUsd: 0.01 });
    expect(JSON.parse(await readFile(report.file!, "utf8")).results).toHaveLength(3);
  });

  it("gives only the orchestrator tools: job alerts by default, job boards only with web", async () => {
    const { specs, runAgent } = fakeAgents([90, 90, 90]);
    await runHunt({ ...req, sample: false, web: true }, { runAgent });
    expect(specs[0]!.allowedTools).toEqual(["mcp__jobs__fetch_job_alerts", "mcp__jobs__fetch_postings"]);
    expect(specs[0]!.hiddenTools).toContain("mcp__jobs__get_postings");
    expect(specs[0]!.hiddenTools).not.toContain("mcp__jobs__fetch_postings");
    const alertsOnly = fakeAgents([], () => []);
    await runHunt({ ...req, sample: false }, { runAgent: alertsOnly.runAgent }).catch(() => undefined);
    expect(alertsOnly.specs[0]!.allowedTools).toEqual(["mcp__jobs__fetch_job_alerts"]);
    expect(alertsOnly.specs[0]!.hiddenTools).toContain("mcp__jobs__fetch_postings");
    expect(specs.slice(1).every((s) => !s.allowedTools && !s.mcpServers)).toBe(true);
  });

  it("drops invented and repeated ids, and survives a failing matcher", async () => {
    const { runAgent } = fakeAgents([new Error("matcher broke"), 50], (ids) => ["made:up", ids[0]!, ids[0]!, ids[1]!]);
    const report = await runHunt(req, { runAgent });
    expect(report.results.map((r) => r.score)).toEqual([50]);
    expect(report.errors).toEqual(["orchestrator: unknown posting id made:up", "matcher broke"]);
  });

  it("sends a rejected pitch back with the issues until it is approved", async () => {
    const { specs, runAgent } = fakeAgents([90, 10, 10], undefined, [["CV does not mention Go"]]);
    const report = await runHunt(req, { runAgent });
    const tailor = specs.filter((s) => s.name.startsWith("tailor"));
    expect(tailor).toHaveLength(2);
    expect(tailor[0]!.prompt).not.toContain("fix_these_issues");
    expect(tailor[1]!.prompt).toContain("CV does not mention Go");
    expect(report.results[0]!.review?.approved).toBe(true);
  });

  it("stops after two revisions and keeps the open issues", async () => {
    const { specs, runAgent } = fakeAgents([90, 10, 10], undefined, [["a"], ["b"], ["c"], ["d"]]);
    const report = await runHunt(req, { runAgent });
    expect(specs.filter((s) => s.name.startsWith("tailor"))).toHaveLength(3);
    expect(report.results[0]).toMatchObject({ pitch: "Hire me", review: { approved: false, issues: ["c"] } });
  });

  it("keeps the pitch, marked as not reviewed, when the Reviewer fails", async () => {
    const { runAgent } = fakeAgents([90, 10, 10], undefined, [new Error("reviewer broke")]);
    const report = await runHunt(req, { runAgent });
    expect(report.results[0]).toMatchObject({ pitch: "Hire me", review: undefined });
    expect(report.errors).toEqual(["reviewer broke"]);
  });

  it("stops at the budget, reports it once and saves what it has", async () => {
    const { runAgent } = fakeAgents([90, 90, 90]);
    const costly = (async (spec: AgentSpec<unknown>) => ({ ...(await runAgent(spec)), costUsd: spec.name === "orchestrator" ? 0.01 : 0.08 })) as RunAgent;
    const report = await runHunt({ ...req, budgetUsd: 0.12 }, { runAgent: costly });
    expect(report.results).toHaveLength(1);
    expect(report.errors).toEqual(["budget of $0.12 reached, remaining steps skipped"]);
    expect(report.file).toBeDefined();
  });

  it("saves nothing when the shortlist is empty", async () => {
    const { specs, runAgent } = fakeAgents([], () => []);
    const report = await runHunt(req, { runAgent });
    expect(report).toMatchObject({ results: [], file: undefined });
    expect(specs).toHaveLength(1);
  });
});

it("mapLimit keeps order and never exceeds the limit", async () => {
  let active = 0;
  let peak = 0;
  const out = await mapLimit([5, 1, 3, 2], 2, async (n) => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, n));
    active--;
    return n;
  });
  expect(out.map((r) => r.status === "fulfilled" && r.value)).toEqual([5, 1, 3, 2]);
  expect(peak).toBe(2);
});

describe("supervise", () => {
  const spec: AgentSpec<string> = { name: "a", system: "", prompt: "", output: z.string(), effort: "low", maxTurns: 1, maxBudgetUsd: 0.5 };
  function setup(outcomes: (string | Error)[]) {
    const events: TraceEvent[] = [];
    const budget = new Budget(1);
    const runAgent = (async () => {
      const o = outcomes.shift()!;
      if (o instanceof Error) throw o;
      return { output: o, costUsd: 0.1 };
    }) as unknown as RunAgent;
    return { events, budget, run: supervise({ runAgent, budget, trace: async (e) => void events.push(e), retryDelayMs: 0 }) };
  }

  it("retries a temporary failure and counts its cost", async () => {
    const { events, budget, run } = setup([new AgentError("a", "overloaded", "", 0.02), "done"]);
    expect(await run(spec)).toBe("done");
    expect(events.map((e) => [e.attempt, e.status, e.error])).toEqual([[1, "error", "overloaded"], [2, "ok", undefined]]);
    expect(budget.spentUsd).toBeCloseTo(0.12);
  });

  it("gives up after one retry, and never retries sign-in or usage-limit errors", async () => {
    const twice = setup([new AgentError("a", "timeout", "", 0), new AgentError("a", "timeout", "", 0), "late"]);
    await expect(twice.run(spec)).rejects.toThrow("timeout");
    for (const code of ["authentication_failed", "rate_limit", "error_max_budget_usd"]) {
      const once = setup([new AgentError("a", code, "", 0), "late"]);
      await expect(once.run(spec)).rejects.toThrow(code);
      expect(once.events).toHaveLength(1);
    }
  });

  it("counts an unknown cost as the whole reservation", async () => {
    const { budget, run } = setup([new AgentError("a", "authentication_failed")]);
    await expect(run(spec)).rejects.toThrow();
    expect(budget.spentUsd).toBeCloseTo(0.5);
  });
});

it("Budget makes agents wait for running ones instead of overspending", async () => {
  const budget = new Budget(0.3);
  const first = await budget.reserve(0.28);
  let second: number | undefined;
  const waiting = budget.reserve(0.28).then((s) => (second = s));
  await Promise.resolve();
  expect(second).toBeUndefined();
  budget.settle(first, 0.1);
  expect(await waiting).toBeCloseTo(0.2);
  budget.settle(second!, 0.2);
  await expect(budget.reserve(0.1)).rejects.toBeInstanceOf(BudgetError);
});
