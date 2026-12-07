import { mkdtemp, cp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { fetchGreenhouse } from "../src/sources/greenhouse.js";
import { fetchLever } from "../src/sources/lever.js";

let client: Client;

beforeAll(async () => {
  // Isolated data dir so tests never touch your real CV or results.
  const tmp = await mkdtemp(path.join(os.tmpdir(), "ahh-"));
  await cp(path.resolve("data/sample-postings.json"), path.join(tmp, "sample-postings.json"));
  await cp(path.resolve("data/cv.example.md"), path.join(tmp, "cv.example.md"));
  process.env.DATA_DIR = tmp;

  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverT);
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientT);
});

describe("MCP server", () => {
  it("lists the four tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["fetch_postings", "get_my_cv", "list_results", "save_results"]);
  });

  it("fetches and filters sample postings", async () => {
    const res = await client.callTool({
      name: "fetch_postings",
      arguments: { source: "sample", companies: ["*"], keyword: "typescript", location: "remote" },
    });
    const { postings, errors } = res.structuredContent as { postings: { id: string }[]; errors: unknown[] };
    expect(errors).toEqual([]);
    expect(postings.map((p) => p.id).sort()).toEqual(["sample:2", "sample:6", "sample:8"]);
  });

  it("returns the example CV when no cv.md exists", async () => {
    const res = await client.callTool({ name: "get_my_cv", arguments: {} });
    expect(res.structuredContent).toMatchObject({ isExample: true });
  });

  it("saves results sorted by score and lists them", async () => {
    await client.callTool({
      name: "save_results",
      arguments: {
        runName: "test run",
        results: [
          { postingId: "sample:7", title: "Junior Java", company: "FinEdge", score: 10, reasons: ["wrong stack"] },
          { postingId: "sample:2", title: "AI Engineer", company: "Agentic AI Co", score: 90, reasons: ["MCP + TS"] },
        ],
      },
    });
    const res = await client.callTool({ name: "list_results", arguments: {} });
    const { runs } = res.structuredContent as { runs: { count: number; top: { postingId: string } }[] };
    expect(runs[0]).toMatchObject({ count: 2, top: { postingId: "sample:2" } });
  });

  it("rejects invalid input (score > 100)", async () => {
    const res = await client.callTool({
      name: "save_results",
      arguments: { runName: "bad", results: [{ postingId: "x", title: "x", company: "x", score: 500, reasons: [] }] },
    });
    expect(res.isError).toBe(true);
  });
});

describe("live sources (mocked HTTP)", () => {
  const mockFetch = (body: unknown, status = 200) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("normalizes Greenhouse jobs and strips escaped HTML", async () => {
    const postings = await fetchGreenhouse(
      { company: "acme", limit: 10 },
      mockFetch({
        jobs: [
          {
            id: 42,
            title: "Frontend Engineer",
            absolute_url: "https://boards.greenhouse.io/acme/jobs/42",
            location: { name: "Tel Aviv" },
            content: "&lt;p&gt;React &amp;amp; TypeScript&lt;/p&gt;",
          },
        ],
      }),
    );
    expect(postings[0]).toMatchObject({ id: "greenhouse:42", location: "Tel Aviv", description: "React & TypeScript" });
  });

  it("normalizes Lever postings", async () => {
    const postings = await fetchLever(
      { company: "acme", limit: 10 },
      mockFetch([{ id: "abc", text: "AI Engineer", hostedUrl: "https://jobs.lever.co/acme/abc", categories: { location: "Remote" }, descriptionPlain: "Agents" }]),
    );
    expect(postings[0]).toMatchObject({ id: "lever:abc", title: "AI Engineer", location: "Remote" });
  });

  it("throws a clear error on HTTP failure", async () => {
    await expect(fetchLever({ company: "nope", limit: 5 }, mockFetch({}, 404))).rejects.toThrow(/HTTP 404/);
  });
});
