# AI Head Hunter

A multi-agent job hunter built with **TypeScript**, the **Model Context Protocol (MCP)** and the **Claude Agent SDK**.
Run it on demand from Claude Desktop, Claude Code, or a web UI: it finds job postings, scores them against your CV, and writes tailored pitches for the best matches.

```
 Claude Desktop / Claude Code / Web UI
              │  (on demand)
              ▼
        Orchestrator agent ──► Matcher agents (parallel) ──► Tailor agent ──► Reviewer agent
              │
              ▼
     ai-head-hunter MCP server
   ┌──────────────┬────────────┬──────────────┬──────────────┐
   │fetch_postings│ get_my_cv  │ save_results │ list_results │
   └──────┬───────┴────────────┴──────────────┴──────────────┘
          ▼
  Greenhouse · Lever · sample data
```

## Status

| Day | Milestone | Status |
|-----|-----------|--------|
| 1 | MCP server with job-search tools | ✅ |
| 2 | Agent team: Orchestrator, Matcher, Tailor | ⏳ |
| 3 | Reviewer loop, tracing, retries, cost limits | ⏳ |
| 4 | `run_job_hunt` on-demand tool, HTTP endpoint, React UI, evals | ⏳ |
| 5 | Deploy to AWS Lambda, demo | ⏳ |

## MCP tools

| Tool | What it does |
|------|--------------|
| `fetch_postings` | Fetches postings from Greenhouse boards, Lever sites, or offline sample data, in parallel, with keyword and location filters. Per-company failures are returned in `errors` instead of failing the call. |
| `get_my_cv` | Returns your CV from `data/cv.md` (git-ignored), or the example CV. |
| `save_results` | Saves scored postings and pitches from a run, sorted by score. |
| `list_results` | Lists past runs with their top match. |

Every tool has a Zod input **and** output schema, so clients get validated, typed `structuredContent`.

## Quick start

```bash
npm install
npm test          # 8 tests, including a real MCP client over an in-memory transport
npm run build
npm run inspect   # opens the MCP Inspector in your browser to call tools by hand
```

Add your CV:

```bash
cp data/cv.example.md data/cv.md   # then edit it; it is git-ignored
```

### Connect to Claude Desktop

Settings → Developer → Edit Config, then add:

```json
{
  "mcpServers": {
    "ai-head-hunter": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/ai-head-hunter/dist/index.js"]
    }
  }
}
```

Restart Claude Desktop and try:

> Get my CV, fetch sample postings for company `*`, score each one 0–100 for fit with short reasons, and save the results as "first-run".

### Connect to Claude Code

```bash
claude mcp add ai-head-hunter -- node /ABSOLUTE/PATH/TO/ai-head-hunter/dist/index.js
```

## Finding company slugs

- Greenhouse: `https://boards.greenhouse.io/<token>` → use `<token>`
- Lever: `https://jobs.lever.co/<name>` → use `<name>`

## Project layout

```
src/
  index.ts          stdio entry point
  server.ts         MCP server and tool definitions
  types.ts          Zod schemas (Posting, Result)
  storage.ts        CV and results on disk (DATA_DIR overrides data/)
  sources/          greenhouse, lever, sample, plus HTML-to-text helpers
data/
  cv.example.md     template CV
  sample-postings.json  offline postings, reused later as the eval set
test/
  server.test.ts
```
