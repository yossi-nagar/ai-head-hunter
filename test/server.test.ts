import { mkdtemp, cp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createServer, TOOL_NAMES } from "../src/server.js";
import { dedupeKey, defaultSources, searchAll } from "../src/sources/index.js";
import { himalayasCountry } from "../src/sources/remote-boards.js";
import { fixMojibake, matchesFilters } from "../src/sources/text.js";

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

beforeEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

describe("MCP server", () => {
  it("TOOL_NAMES matches the registered tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
  });

  it("lists the seven tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["fetch_job_alerts", "fetch_postings", "get_my_cv", "get_postings", "inspect_alert_emails", "list_results", "save_results"]);
  });

  it("returns short descriptions by default and full text via get_postings", async () => {
    const res = await client.callTool({ name: "fetch_postings", arguments: { sources: ["sample"], query: "mcp" } });
    const { postings } = res.structuredContent as { postings: { id: string; description: string }[] };
    expect(postings.length).toBeGreaterThan(0);
    expect(postings.every((p) => p.description.length <= 420)).toBe(true);

    const full = await client.callTool({ name: "get_postings", arguments: { ids: [postings[0]!.id, "nope:1"] } });
    expect(full.structuredContent).toMatchObject({ postings: [{ id: postings[0]!.id }], missing: ["nope:1"] });
  });

  it("fetch_postings needs no companies (sample source, filtered)", async () => {
    const res = await client.callTool({
      name: "fetch_postings",
      arguments: { sources: ["sample"], query: "typescript", location: "remote" },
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

// ------------------------------------------------------------------ search across all employers
/** Fake HTTP: routes by host so each source gets its own canned response. */
function fakeFetch(routes: Record<string, unknown | Error>): typeof fetch {
  return (async (input: string | URL) => {
    const host = new URL(String(input)).host;
    const body = routes[host];
    if (body === undefined) return new Response("not found", { status: 404 });
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
}

const today = new Date().toISOString();

const ROUTES = {
  "remotive.com": {
    jobs: [
      { id: 1, url: "https://remotive.com/1", title: "Senior React Engineer", company_name: "Acme", publication_date: today, candidate_required_location: "Worldwide", description: "<p>React &amp; TypeScript</p>" },
      { id: 2, url: "https://remotive.com/2", title: "React Developer", company_name: "UsOnly", publication_date: today, candidate_required_location: "USA", description: "React" },
    ],
  },
  "remoteok.com": [
    { legal: "API Terms of Service: link back" },
    { id: "9", epoch: Math.floor(Date.now() / 1000), company: "Acme", position: "Senior React Engineer", tags: ["react"], description: "dup of remotive", location: "", url: "https://remoteok.com/remote-jobs/9" },
    { id: "10", epoch: Math.floor(Date.now() / 1000), company: "Globex", position: "Frontend Lead", tags: ["react", "typescript"], description: "lead", location: "Israel", url: "https://remoteok.com/remote-jobs/10" },
  ],
  "himalayas.app": new Error("socket hang up"),
};

describe("searchAll", () => {
  it("defaults to the free search sources; jsearch only when named, even with a key", () => {
    expect(defaultSources()).toEqual(["remotive", "remoteok", "himalayas"]);
    process.env.RAPIDAPI_KEY = "x";
    expect(defaultSources()).toEqual(["remotive", "remoteok", "himalayas"]);
  });

  it("searches all employers, filters, de-duplicates and tolerates a failing source", async () => {
    const res = await searchAll({ query: "react", location: "Israel", limit: 20 }, fakeFetch(ROUTES));

    // UsOnly is filtered out by location; Acme appears on two boards but is kept once; Worldwide passes.
    expect(res.postings.map((p) => `${p.company}:${p.title}`).sort()).toEqual([
      "Acme:Senior React Engineer",
      "Globex:Frontend Lead",
    ]);
    expect(res.postings.find((p) => p.company === "Acme")?.description).toBe("React & TypeScript");
    expect(res.errors).toEqual([{ source: "himalayas", error: "socket hang up" }]);
    expect(res.skipped).toEqual([]); // jsearch is not a default when no key is set
  });

  it("de-duplicates by company and title without merging Hebrew titles or C++ / C#", () => {
    const key = (company: string, title: string) => dedupeKey({ company, title });
    expect(key("Acme, Inc.", "Senior Dev - React")).toBe(key("acme inc", "senior dev (React"));
    expect(key("אקמה", "מפתח תוכנה")).not.toBe(key("אקמה", "ארכיטקט ענן"));
    expect(key("Acme", "C++ Developer")).not.toBe(key("Acme", "C# Developer"));
  });

  it("reports jsearch as skipped when asked for explicitly without a key", async () => {
    const res = await searchAll({ sources: ["jsearch"], limit: 5 }, fakeFetch({}));
    expect(res.skipped).toEqual([{ source: "jsearch", reason: "RAPIDAPI_KEY is not set" }]);
  });

  it("uses JSearch with the key and passes location in the query", async () => {
    process.env.RAPIDAPI_KEY = "x";
    let calledUrl = "";
    const f = (async (input: string | URL) => {
      calledUrl = String(input);
      return new Response(
        JSON.stringify({
          data: [{ job_id: "j1", job_title: "Frontend Engineer", employer_name: "Wix", job_city: "Tel Aviv-Yafo", job_country: "IL", job_apply_link: "https://x", job_description: "React" }],
        }),
      );
    }) as unknown as typeof fetch;
    const res = await searchAll({ sources: ["jsearch"], query: "frontend react", location: "Israel", postedWithinDays: 7, limit: 10 }, f);
    expect(decodeURIComponent(calledUrl).replace(/\+/g, " ")).toContain("query=frontend react in Israel");
    expect(calledUrl).toContain("date_posted=week");
    expect(res.postings[0]).toMatchObject({ id: "jsearch:j1", company: "Wix", location: "Tel Aviv-Yafo, IL" });
  });

  it("companies are optional, and when given they read company boards", async () => {
    const res = await searchAll(
      { companies: ["acme"], limit: 10 },
      fakeFetch({
        "boards-api.greenhouse.io": { jobs: [{ id: 42, title: "Frontend Engineer", absolute_url: "https://gh/42", location: { name: "Tel Aviv" }, content: "&lt;p&gt;React&lt;/p&gt;" }] },
        "api.lever.co": new Error("boom"),
      }),
    );
    expect(res.postings.map((p) => p.id)).toEqual(["greenhouse:42"]);
    expect(res.errors).toEqual([{ source: "lever:acme", error: "boom" }]);
  });
});

describe("matchesFilters", () => {
  const p = { title: "React Dev", description: "typescript", location: "Germany", postedAt: "2020-01-01" };
  it("needs every keyword", () => {
    expect(matchesFilters(p, { query: "react typescript" })).toBe(true);
    expect(matchesFilters(p, { query: "react python" })).toBe(false);
  });
  it("drops old postings", () => {
    expect(matchesFilters(p, { postedWithinDays: 7 })).toBe(false);
  });
  it("matches whole words only", () => {
    const sales = { title: "Account Executive", description: "reactive and proactive support", location: "US" };
    expect(matchesFilters(sales, { query: "react" })).toBe(false);
    expect(matchesFilters({ ...sales, description: "React, Node.js" }, { query: "react node.js" })).toBe(true);
  });
  it("keeps worldwide postings for any location", () => {
    expect(matchesFilters({ ...p, location: "Worldwide" }, { location: "Israel" })).toBe(true);
    expect(matchesFilters(p, { location: "Israel" })).toBe(false);
  });
});

describe("live-data fixes", () => {
  it("repairs mojibake from Remote OK", () => {
    expect(fixMojibake("the countryâ\u0080\u0099s top")).toBe("the country\u2019s top");
    expect(fixMojibake("plain text")).toBe("plain text");
  });

  it("uses the Himalayas search API with keyword and country", async () => {
    const urls: string[] = [];
    const f = (async (input: string | URL) => {
      urls.push(String(input));
      const page = new URL(String(input)).searchParams.get("page");
      const jobs =
        page === "1"
          ? [{ guid: "g1", title: "Senior React Engineer", companyName: "Acme", description: "React", locationRestrictions: ["Israel", "Cyprus"], applicationLink: "https://h/1", pubDate: Math.floor(Date.now() / 1000) }]
          : [];
      return new Response(JSON.stringify({ jobs }));
    }) as unknown as typeof fetch;
    const res = await searchAll({ sources: ["himalayas"], query: "react", location: "Israel", limit: 5 }, f);
    expect(urls[0]).toContain("/jobs/api/search?");
    expect(urls[0]).toContain("q=react");
    expect(urls[0]).toContain("country=Israel");
    expect(res.postings.map((p) => p.id)).toEqual(["himalayas:g1"]);
  });

  it("gives Himalayas a country, not a city", () => {
    for (const place of ["Tel Aviv", "Tel Aviv-Yafo, Israel", "Herzliya", "תל אביב", "Israel"]) expect(himalayasCountry(place)).toBe("Israel");
    expect(himalayasCountry("Berlin, Germany")).toBe("Germany");
    for (const any of [undefined, "", "Remote", "worldwide"]) expect(himalayasCountry(any)).toBeUndefined();
  });

  it("explains a JSearch 403", async () => {
    process.env.RAPIDAPI_KEY = "x";
    const res = await searchAll({ sources: ["jsearch"], limit: 5 }, fakeFetch({}));
    expect(res.errors[0]?.error).toMatch(/404/); // fake returns 404 for unknown hosts
    const res403 = await searchAll(
      { sources: ["jsearch"], limit: 5 },
      (async () => new Response("", { status: 403 })) as unknown as typeof fetch,
    );
    expect(res403.errors[0]?.error).toMatch(/subscribe/);
  });
});
