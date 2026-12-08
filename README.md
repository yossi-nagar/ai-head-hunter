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
  JSearch (LinkedIn/Indeed/Glassdoor via Google Jobs) · Remotive · Remote OK · Himalayas
  + optional Greenhouse / Lever company boards · offline sample data
```

## Status

| Day | Milestone | Status |
|-----|-----------|--------|
| 1 | MCP server with job-search tools | ✅ |
| 2 | Agent team: Orchestrator, Matcher, Tailor | ✅ |
| 3 | Reviewer loop, tracing, retries, cost limits | ✅ |
| 4 | `run_job_hunt` on-demand tool, HTTP endpoint, React UI, evals | ⏳ |
| 5 | Deploy to AWS Lambda, demo | ⏳ |

## MCP tools

| Tool | What it does |
|------|--------------|
| `fetch_postings` | Searches **all employers** across every configured job source in parallel, with `query`, `location` and `postedWithinDays` filters. Duplicates across boards are removed. Keywords match whole words only. `companies` is optional and adds specific Greenhouse/Lever boards. Failing or unconfigured sources show up in `errors` / `skipped` instead of failing the call. |
| `get_postings` | Returns the full text of postings by id. Search results carry 400-character summaries to keep the agent's context small; the agent reads the full text only for postings worth a closer look. |
| `fetch_job_alerts` | Reads the job-alert emails that **LinkedIn, AllJobs and GotFriends** send to your Gmail and turns them into postings. Your saved searches on those sites decide what comes in. Read-only IMAP. |
| `inspect_alert_emails` | Debug tool: shows the raw text and links of a site's recent alert emails and how many jobs the parser found. |
| `get_my_cv` | Returns your CV from `data/cv.md` (git-ignored), or the example CV. |
| `save_results` | Saves scored postings and pitches from a run, sorted by score. |
| `list_results` | Lists past runs with their top match. |

Every tool has a Zod input **and** output schema, so clients get validated, typed `structuredContent`.

## Quick start

```bash
npm install
npm test          # includes a real MCP client over an in-memory transport
npm run build
npm run inspect   # opens the MCP Inspector in your browser to call tools by hand
```

Add your CV:

```bash
cp data/cv.example.md data/cv.md   # then edit it; it is git-ignored
```

### Connect to Claude Desktop

Open `claude_desktop_config.json` from Settings → Developer → Edit Config. If your version has no Developer section, open the file directly. On Windows, this PowerShell command finds it (the location can vary by version):

```powershell
Get-ChildItem "$env:APPDATA\Claude", "$env:LOCALAPPDATA\Claude-Data" -Recurse -Depth 2 -Filter claude_desktop_config.json -ErrorAction Ignore
```

Then add:

```json
{
  "mcpServers": {
    "ai-head-hunter": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/ai-head-hunter/dist/index.js"],
      "env": { "RAPIDAPI_KEY": "your-rapidapi-key" }
    }
  }
}
```

Restart Claude Desktop and try:

> Get my CV, search for senior frontend or AI engineer jobs in Israel posted in the last 7 days, score each one 0–100 for fit with short reasons, and save the results as "first-run".

### Connect to Claude Code

Run `npm run build` first. These commands ask for the key with a hidden prompt, so it stays out of your shell history. Run them one line at a time from the project folder.

PowerShell 7:

```powershell
$key = Read-Host "RapidAPI key" -MaskInput
claude mcp add ai-head-hunter --scope user -e "RAPIDAPI_KEY=$key" '--' node "$PWD\dist\index.js"
Remove-Variable key
```

Bash:

```bash
read -rsp "RapidAPI key: " key; echo
claude mcp add ai-head-hunter --scope user -e "RAPIDAPI_KEY=$key" -- node "$PWD/dist/index.js"
unset key
```

`--scope user` makes the server available in every folder. The key is stored in plain text in `~/.claude.json`, so don't share or commit that file. Start a new Claude Code session, then type `/mcp` to see the server and its tools.

## Run the agent team

```bash
npm run hunt -- "senior full stack engineer in Israel" --sample --max 3 --pitches 1   # fictional postings
npm run hunt -- "senior full stack or AI engineer, Tel Aviv area, last 7 days"
```

1. The **Orchestrator** searches with this project's MCP tools and returns a shortlist of posting ids.
2. One **Matcher** per posting scores it 0-100 against your CV, up to four at a time.
3. The **Tailor** writes a pitch for the best matches, using only facts from your CV.
4. The **Reviewer** checks every claim against your CV and the posting, and sends the pitch back for up to two fixes.
   A pitch it never approved is still saved, clearly marked.

Code drives the steps and looks postings up by id, so an agent cannot invent a job. Agents get no file, shell or web tools,
because posting text is untrusted. Results are saved in `data/results/`.

- **Node:** this command needs 22.9 or later.
- **Claude access:** uses your Claude Code login, or `ANTHROPIC_API_KEY` if it is set. Every run uses tokens; the estimate is printed at the end.
- **Job sources:** copy `.env.example` to `.env` (git-ignored) and fill in the Gmail and RapidAPI values. Keys given to `claude mcp add` are not visible to this command.
- **Cost limit:** `--budget 3` caps the whole run (estimated USD, default 3). At the limit, remaining steps are skipped and finished results are saved. A run can end slightly over, by the last request of each running agent.
- **Retries:** a timeout (5 minutes), crash or overload is retried once. Sign-in, billing and usage-limit errors are not.
- **Trace:** `data/traces/*.jsonl` (git-ignored) has one line per agent attempt: time, tokens, cost and error code, with no CV or pitch text.
- **Model:** `claude-opus-5-5`. Set `HEAD_HUNTER_MODEL` to use another one.

## Job-alert emails (LinkedIn, AllJobs, GotFriends)

This is the main source for jobs in Israel. No scraping: the sites email you, and the server reads those emails.

1. Set up job alerts on each site for your target roles, sent to your Gmail.
2. Turn on 2-Step Verification for your Google account, then create an app password at
   https://myaccount.google.com/apppasswords (name it "ai-head-hunter").
3. Add both values to the server's environment:

```bash
claude mcp remove ai-head-hunter
claude mcp add ai-head-hunter \
  -e GMAIL_USER=you@gmail.com \
  -e GMAIL_APP_PASSWORD="abcd efgh ijkl mnop" \
  -e RAPIDAPI_KEY=your-key \
  -- node /ABSOLUTE/PATH/TO/ai-head-hunter/dist/index.js
```

The server opens "All Mail" **read-only**, searches with Gmail's own syntax
(`from:(jobalerts-noreply@linkedin.com OR alljob.co.il OR alljobs.co.il OR gotfriends.co.il) newer_than:7d`), and parses links to job pages,
including links hidden inside click-tracking redirects. The same job across several daily alerts is kept once.
The email and posting limits are shared fairly between the sites, so one long alert cannot crowd out the others.
You can revoke the app password at any time from the same Google page.

## Job sources (APIs)

| Source | Covers | Key |
|--------|--------|-----|
| `jsearch` | All employers, any country: LinkedIn, Indeed, Glassdoor and company sites via Google for Jobs. **The main source for on-site / hybrid jobs in Israel.** | `RAPIDAPI_KEY` (free tier on RapidAPI → subscribe to "JSearch") |
| `remotive` | Remote jobs, all employers | none |
| `remoteok` | Remote jobs, all employers (credit Remote OK and link to its posting URL) | none |
| `himalayas` | Remote jobs, all employers; searched by keyword and country on the server | none |
| `greenhouse` / `lever` | One company's board per slug, only when you pass `companies` | none |
| `sample` | 8 fictional postings for offline demos and evals | none |

With no `sources` argument, every free source runs, plus `jsearch` when `RAPIDAPI_KEY` is set.

Company slugs: `boards.greenhouse.io/<token>` and `jobs.lever.co/<name>`.

## Project layout

```
src/
  index.ts          stdio entry point
  server.ts         MCP server and tool definitions
  types.ts          Zod schemas (Posting, Result)
  storage.ts        CV and results on disk (DATA_DIR overrides data/)
  hunt.ts           command line for the agent team
  agents/           run-agent.ts (one Claude Agent SDK call), supervisor.ts (budget, retries, trace)
                    and hunt.ts (Orchestrator → Matchers → Tailor ⇄ Reviewer)
  alerts/           gmail.ts (IMAP, read-only) and parsers.ts (LinkedIn, AllJobs, GotFriends)
  sources/          jsearch, remote-boards (remotive, remoteok, himalayas),
                    greenhouse, lever, sample; index.ts fans out + de-dupes
data/
  cv.example.md     template CV
  sample-postings.json  offline postings, reused later as the eval set
test/
  server.test.ts, alerts.test.ts, hunt.test.ts
```
