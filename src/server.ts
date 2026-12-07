import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SOURCES } from "./sources/index.js";
import { listResults, readCv, saveResults } from "./storage.js";
import { PostingSchema, ResultSchema, type Posting } from "./types.js";

/** Helper: return the same data as text (for any client) and as structuredContent (for typed clients). */
function ok<T extends Record<string, unknown>>(data: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

export function createServer(): McpServer {
  const server = new McpServer({ name: "ai-head-hunter", version: "0.1.0" });

  // ---------------------------------------------------------------- fetch_postings
  server.registerTool(
    "fetch_postings",
    {
      title: "Fetch job postings",
      description:
        "Fetch open job postings from public company job boards and return them in one normalized format. " +
        "Use source 'greenhouse' with board tokens (boards.greenhouse.io/<token>), 'lever' with site names " +
        "(jobs.lever.co/<name>), or 'sample' with company '*' for offline demo data. " +
        "Several companies are fetched in parallel; a failing company is reported in `errors` and does not fail the call.",
      inputSchema: {
        source: z.enum(["greenhouse", "lever", "sample"]),
        companies: z.array(z.string().min(1)).min(1).max(20).describe("Board tokens / site names, or ['*'] for sample"),
        keyword: z.string().optional().describe("All words must appear in title or description, e.g. 'react typescript'"),
        location: z.string().optional().describe("Substring match on location, e.g. 'Tel Aviv' or 'Remote'"),
        limit: z.number().int().min(1).max(50).default(10).describe("Max postings per company"),
      },
      outputSchema: {
        postings: z.array(PostingSchema),
        errors: z.array(z.object({ company: z.string(), error: z.string() })),
      },
    },
    async ({ source, companies, keyword, location, limit }) => {
      const fetcher = SOURCES[source];
      const settled = await Promise.allSettled(
        companies.map((company) => fetcher({ company, keyword, location, limit })),
      );
      const postings: Posting[] = [];
      const errors: { company: string; error: string }[] = [];
      settled.forEach((r, i) => {
        if (r.status === "fulfilled") postings.push(...r.value);
        else errors.push({ company: companies[i]!, error: String(r.reason?.message ?? r.reason) });
      });
      return ok({ postings, errors });
    },
  );

  // ---------------------------------------------------------------- get_my_cv
  server.registerTool(
    "get_my_cv",
    {
      title: "Get my CV",
      description:
        "Return the candidate's CV as Markdown. Call this before scoring postings or writing a tailored pitch. " +
        "If `isExample` is true the user has not added their own CV yet (data/cv.md) — mention that.",
      inputSchema: {},
      outputSchema: { cv: z.string(), isExample: z.boolean() },
    },
    async () => {
      const { text, isExample } = await readCv();
      return ok({ cv: text, isExample });
    },
  );

  // ---------------------------------------------------------------- save_results
  server.registerTool(
    "save_results",
    {
      title: "Save match results",
      description:
        "Save scored postings (and optional tailored pitches) from a job-hunt run. Results are stored sorted by score. " +
        "Call once per run with all results.",
      inputSchema: {
        runName: z.string().min(1).max(60).describe("Short label, e.g. 'senior-frontend-tlv'"),
        results: z.array(ResultSchema).min(1),
      },
      outputSchema: { file: z.string(), saved: z.number() },
    },
    async ({ runName, results }) => {
      const file = await saveResults(runName, results);
      return ok({ file, saved: results.length });
    },
  );

  // ---------------------------------------------------------------- list_results
  server.registerTool(
    "list_results",
    {
      title: "List past runs",
      description: "List saved job-hunt runs, newest first, with the top match of each.",
      inputSchema: {},
      outputSchema: {
        runs: z.array(
          z.object({ file: z.string(), runName: z.string(), count: z.number(), top: ResultSchema.optional() }),
        ),
      },
    },
    async () => ok({ runs: await listResults() }),
  );

  return server;
}
