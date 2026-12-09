# AI Head Hunter

A multi-agent job hunter built with **TypeScript**, the **Model Context Protocol (MCP)** and the **Claude Agent SDK**.
It reads the job alerts that AllJobs, GotFriends and LinkedIn email you, scores every job against your CV, and emails you the good matches: a daily report, and a live alert seconds after a new AllJobs email arrives.
It can also run on demand from Claude Desktop or Claude Code, and write tailored pitches for the best matches.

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
  Job-alert emails in Gmail (AllJobs · GotFriends · LinkedIn)
  + optional, off by default: Remotive · Remote OK · Himalayas · JSearch (RapidAPI) · Greenhouse / Lever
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

## Job report and live alerts

```bash
npm run report                      # every job in the last 24 hours of alerts, scored; prints and saves the report
npm run report -- --email           # same, and emails it to you
npm run watch                       # waits for new AllJobs alerts and emails you each job that scores 75 or more
```

- **Report:** reads every alert email from AllJobs, GotFriends and LinkedIn in the last `--hours` (default 24), scores every job in them
  and lists those at `--min-score` (default 75) or above, best first, with the reasons in Hebrew, written to you ("יש לך"). The HTML report is saved in `data/reports/`.
  A day of alerts (about 180 jobs) took 80 seconds and cost about $1.35.
- **Watch:** keeps a connection to Gmail open (IMAP IDLE), so a new alert is handled within seconds; it also checks every 5 minutes in case a push is missed.
  It emails only jobs at the minimum score that it has not emailed before. `--sites alljobs,gotfriends` watches more sites.
  Limits: `--budget` per alert (default $1) and `--daily-budget` (default $5). After a restart it continues where it stopped, skipping alerts older than 24 hours.
  Stop it with Ctrl+C.
- **No double cost:** scores are kept in `data/scores.json` for 30 days, so a job that appears in several alerts is scored once. Changing your CV scores jobs again.
- **Batches:** each Matcher run scores 8 jobs, so the CV is sent once per 8 jobs rather than once per job.
- **Email:** sent through Gmail with the same app password, to `REPORT_TO` or to yourself.
- **Emails only, full descriptions only:** no job site is visited. A job is scored only when its email has the whole description:
  not missing, not cut off with "...", and at least 200 characters. Today that means GotFriends: LinkedIn alerts have no
  descriptions and AllJobs alerts cut them at about 140 characters. Skipped jobs are counted in the report.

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
- **Job sources:** copy `.env.example` to `.env` (git-ignored) and fill in the Gmail values. Keys given to `claude mcp add` are not visible to this command.
  By default the Orchestrator reads only your job alerts. `--web` adds the remote job boards abroad.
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
  -- node /ABSOLUTE/PATH/TO/ai-head-hunter/dist/index.js
```

The server opens "All Mail" **read-only**, searches with Gmail's own syntax
(`from:(jobalerts-noreply@linkedin.com OR alljob.co.il OR alljobs.co.il OR gotfriends.co.il) newer_than:7d`), and parses links to job pages,
including links hidden inside click-tracking redirects. The same job across several daily alerts is kept once.
The email and posting limits are shared fairly between the sites, so one long alert cannot crowd out the others.
You can revoke the app password at any time from the same Google page.

## Job sources (APIs, optional)

Not used by the report, the watcher, or the agent team unless you pass `--web`. Only for searches abroad.

| Source | Covers | Key |
|--------|--------|-----|
| `jsearch` | All employers, any country: LinkedIn, Indeed, Glassdoor and company sites via Google for Jobs. Only when named in `sources`. | `RAPIDAPI_KEY` (RapidAPI → subscribe to "JSearch") |
| `remotive` | Remote jobs, all employers | none |
| `remoteok` | Remote jobs, all employers (credit Remote OK and link to its posting URL) | none |
| `himalayas` | Remote jobs, all employers; searched by keyword and country on the server | none |
| `greenhouse` / `lever` | One company's board per slug, only when you pass `companies` | none |
| `sample` | 8 fictional postings for offline demos and evals | none |

With no `sources` argument, the free sources run. `jsearch` runs only when named, even if `RAPIDAPI_KEY` is set.

Company slugs: `boards.greenhouse.io/<token>` and `jobs.lever.co/<name>`.

## Project layout

```
src/
  index.ts          stdio entry point
  server.ts         MCP server and tool definitions
  types.ts          Zod schemas (Posting, Result)
  storage.ts        CV and results on disk (DATA_DIR overrides data/)
  hunt.ts           command line for the agent team
  report.ts         command line for the job report;  watch.ts: the live alert watcher
  report-html.ts    the report as an HTML email (Hebrew, right to left);  mailer.ts: sends it through Gmail
  agents/           run-agent.ts (one Claude Agent SDK call), supervisor.ts (budget, retries, trace),
                    score.ts (batch Matcher with stored scores), alerts-report.ts (alert emails → scored jobs)
                    and hunt.ts (Orchestrator → Matchers → Tailor ⇄ Reviewer)
  alerts/           gmail.ts (IMAP, read-only, plus the IDLE watcher) and parsers.ts (LinkedIn, AllJobs, GotFriends)
  sources/          jsearch, remote-boards (remotive, remoteok, himalayas),
                    greenhouse, lever, sample; index.ts fans out + de-dupes
data/
  cv.example.md     template CV
  sample-postings.json  offline postings, reused later as the eval set
test/
  server.test.ts, alerts.test.ts, hunt.test.ts, report.test.ts
```
