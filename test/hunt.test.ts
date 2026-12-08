import { cp, mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { mapLimit, runHunt } from "../src/agents/hunt.js";
import type { AgentSpec, RunAgent } from "../src/agents/run-agent.js";

beforeAll(async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "ahh-"));
  for (const f of ["sample-postings.json", "cv.example.md"]) await cp(path.resolve("data", f), path.join(tmp, f));
  process.env.DATA_DIR = tmp;
});

const req = { goal: "any", maxMatches: 3, maxPitches: 1, minScore: 70, sample: true };

/** Fake agents. The orchestrator really calls the MCP server it was given; `scores` go to the matchers in order. */
function fakeAgents(scores: (number | Error)[], pick = (ids: string[]) => ids) {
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
    expect(specs.map((s) => s.name.split(" ")[0])).toEqual(["orchestrator", "matcher", "matcher", "matcher", "tailor"]);
    expect(report.costUsd).toBeCloseTo(0.05);
    expect(JSON.parse(await readFile(report.file!, "utf8")).results).toHaveLength(3);
  });

  it("gives only the orchestrator tools, and only search tools", async () => {
    const { specs, runAgent } = fakeAgents([90, 90, 90]);
    await runHunt({ ...req, sample: false }, { runAgent });
    expect(specs[0]!.allowedTools).toEqual(["mcp__jobs__fetch_postings", "mcp__jobs__fetch_job_alerts"]);
    expect(specs.slice(1).every((s) => !s.allowedTools && !s.mcpServers)).toBe(true);
  });

  it("drops invented and repeated ids, and survives a failing matcher", async () => {
    const { runAgent } = fakeAgents([new Error("matcher broke"), 50], (ids) => ["made:up", ids[0]!, ids[0]!, ids[1]!]);
    const report = await runHunt(req, { runAgent });
    expect(report.results.map((r) => r.score)).toEqual([50]);
    expect(report.errors).toEqual(["orchestrator: unknown posting id made:up", "matcher broke"]);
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
