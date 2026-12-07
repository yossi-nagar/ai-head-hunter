import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SOURCES, searchAll } from "./sources/index.js";
import { listResults, readCv, saveResults } from "./storage.js";
import { PostingSchema, ResultSchema, SOURCE_NAMES } from "./types.js";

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
      title: "Search job postings",
      description:
        "Search open job postings across ALL employers and return them in one normalized, de-duplicated list. " +
        "By default it searches every available job-search source in parallel: " +
        Object.values(SOURCES)
          .filter((s) => s.kind === "search")
          .map((s) => `'${s.name}' (${s.coverage})`)
          .join("; ") +
        ". Optionally pass `companies` to also read specific Greenhouse/Lever company boards, " +
        "or sources ['sample'] for offline demo data. " +
        "Sources that fail or are not configured are listed in `errors` / `skipped` and never fail the whole call.",
      inputSchema: {
        query: z.string().optional().describe("Role and skills, e.g. 'senior frontend react'. Every word must match."),
        location: z
          .string()
          .optional()
          .describe("e.g. 'Israel', 'Tel Aviv'. Worldwide remote postings are always kept."),
        postedWithinDays: z.number().int().min(1).max(90).optional().describe("Only fresh postings, e.g. 7"),
        sources: z.array(z.enum(SOURCE_NAMES)).optional().describe("Leave empty to search all available sources"),
        companies: z
          .array(z.string().min(1))
          .max(20)
          .optional()
          .describe("Optional Greenhouse/Lever slugs, only when you want specific companies"),
        limit: z.number().int().min(1).max(50).default(20).describe("Max postings per source"),
      },
      outputSchema: {
        postings: z.array(PostingSchema),
        errors: z.array(z.object({ source: z.string(), error: z.string() })),
        skipped: z.array(z.object({ source: z.string(), reason: z.string() })),
        stats: z.array(z.object({ source: z.string(), count: z.number() })),
      },
    },
    async (args) => ok({ ...(await searchAll(args)) }),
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
