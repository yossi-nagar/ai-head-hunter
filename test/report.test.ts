import { cp, mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { scoreAlerts } from "../src/agents/alerts-report.js";
import type { AgentSpec, RunAgent } from "../src/agents/run-agent.js";
import { scorePostings } from "../src/agents/score.js";
import { hasFullDescription, type AlertEmail } from "../src/alerts/parsers.js";
import { buildReport } from "../src/report-html.js";
import { parseSites } from "../src/report-args.js";
import { cvHash, loadScores, saveScores, type StoredScore } from "../src/storage.js";
import type { Posting } from "../src/types.js";

beforeAll(async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "ahh-report-"));
  await cp(path.resolve("data", "cv.example.md"), path.join(tmp, "cv.example.md"));
  process.env.DATA_DIR = tmp;
});

const posting = (id: string): Posting => ({
  id, source: "alljobs", company: `Co ${id}`, title: `Dev ${id}`, location: "תל אביב", url: `https://www.alljobs.co.il/x?JobID=${id}`, description: "React",
});

/** A fake batch Matcher: score = the number in the id, unless `skip` names it. */
function fakeMatcher(skip: string[] = [], fail = false) {
  const specs: AgentSpec<unknown>[] = [];
  const run = async <T>(spec: AgentSpec<T>): Promise<T> => {
    specs.push(spec as AgentSpec<unknown>);
    if (fail) throw new Error("matcher broke");
    const ids = [...spec.prompt.matchAll(/"id": "([^"]+)"/g)].map((m) => m[1]!).filter((id) => !skip.includes(id));
    return spec.output.parse({ scores: ids.map((id) => ({ id, score: Number(id.split(":")[1]), reasons: ["r"] })) });
  };
  return { specs, run };
}

describe("scorePostings", () => {
  it("scores in batches, best first, and stores the scores", async () => {
    const { specs, run } = fakeMatcher();
    const store = new Map<string, StoredScore>();
    const res = await scorePostings(["a:60", "a:90", "a:80", "a:70", "a:50"].map(posting), { run, cv: "my cv", store, batchSize: 2 });
    expect(specs).toHaveLength(3);
    expect(res.results.map((r) => r.score)).toEqual([90, 80, 70, 60, 50]);
    expect(res.reused).toBe(0);
    expect(store.get("a:90")).toMatchObject({ score: 90, cv: cvHash("my cv") });
  });

  it("reuses stored scores for the same CV, and scores again for a new CV", async () => {
    const store = new Map<string, StoredScore>([["a:90", { score: 77, reasons: ["old"], scoredAt: new Date().toISOString(), cv: cvHash("my cv") }]]);
    const same = fakeMatcher();
    const res = await scorePostings([posting("a:90"), posting("a:40")], { run: same.run, cv: "my cv", store });
    expect(same.specs).toHaveLength(1);
    expect(same.specs[0]!.prompt).not.toContain("a:90");
    expect(res.reused).toBe(1);
    expect(res.results.map((r) => r.score)).toEqual([77, 40]);

    const changed = fakeMatcher();
    await scorePostings([posting("a:90")], { run: changed.run, cv: "new cv", store });
    expect(changed.specs).toHaveLength(1);
    expect(store.get("a:90")!.score).toBe(90);
  });

  it("reports postings the Matcher skipped, and a failed batch", async () => {
    const skipped = await scorePostings([posting("a:10"), posting("a:20")], { run: fakeMatcher(["a:20"]).run, cv: "x", store: new Map() });
    expect(skipped.results.map((r) => r.postingId)).toEqual(["a:10"]);
    expect(String(skipped.errors[0])).toContain("a:20");
    const failed = await scorePostings([posting("a:10")], { run: fakeMatcher([], true).run, cv: "x", store: new Map() });
    expect(failed.results).toEqual([]);
    expect(failed.errors).toHaveLength(1);
  });
});

describe("score store", () => {
  it("merges with the file and forgets old scores", async () => {
    const now = new Date().toISOString();
    await saveScores(new Map([["a", { score: 1, reasons: [], scoredAt: now, cv: "c", notifiedAt: now }]]));
    await saveScores(new Map([
      ["a", { score: 2, reasons: [], scoredAt: now, cv: "c" }],
      ["old", { score: 3, reasons: [], scoredAt: "2020-01-01T00:00:00.000Z", cv: "c" }],
    ]));
    const store = await loadScores();
    expect(store.get("a")).toMatchObject({ score: 2, notifiedAt: now }); // a report must not undo "already emailed"
    expect(store.has("old")).toBe(false);
  });
});

const alert: AlertEmail = {
  messageId: "1",
  from: "LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>",
  subject: "2 new jobs",
  date: new Date(),
  text: "",
  html: `<table>
    <tr><td><a href="https://www.linkedin.com/comm/jobs/view/4123456789/">Senior Full Stack Engineer</a><p>Wix</p><p>Tel Aviv, Israel</p></td></tr>
    <tr><td><a href="https://www.linkedin.com/comm/jobs/view/4987654321/">Cloud Solutions Architect</a><p>Monday.com</p><p>Israel</p></td></tr>
  </table>`,
};

const full = "דרוש/ה Full Stack Developer בכיר/ה לצוות מוצר. " + "עבודה עם React, Node.js ו-AWS, הובלת פיצ'רים מקצה לקצה. ".repeat(4);
const gotfriends: AlertEmail = {
  messageId: "2",
  from: "GotFriends (gotfriends.co.il)",
  subject: "משרות חמות",
  date: new Date(),
  text: "",
  html: `<p><a href="https://www.gotfriends.co.il/jobslobby/software/full-stack-developer/155001/">Full Stack Developer בחברת סטארט-אפ</a><br>סטארט-אפ<br>ת"א והמרכז<br>${full}</p>
    <p><a href="https://www.gotfriends.co.il/jobslobby/software/full-stack-developer/155002/">Backend Developer בחברת פינטק</a><br>פינטק<br>ת"א והמרכז<br>${full}</p>`,
};

describe("scoreAlerts", () => {
  it("scores only jobs with a full description, asks for reasons to the reader and keeps those at the minimum score", async () => {
    const specs: AgentSpec<unknown>[] = [];
    const runAgent = (async (spec: AgentSpec<unknown>) => {
      specs.push(spec);
      const ids = [...spec.prompt.matchAll(/"id": "([^"]+)"/g)].map((m) => m[1]!);
      const scores = ids.map((id) => ({ id, score: id.endsWith("001") ? 80 : 60, reasons: ["יש לך ניסיון"] }));
      return { output: spec.output.parse({ scores }), costUsd: 0.05 };
    }) as RunAgent;
    const req = { emails: [alert, gotfriends], sites: ["linkedin", "gotfriends", "alljobs"] as const, minScore: 75, budgetUsd: 1, runName: "t" };
    const run = await scoreAlerts({ ...req, sites: [...req.sites] }, { runAgent });
    expect(specs).toHaveLength(1);
    expect(specs[0]!.prompt).toContain("second person");
    expect(specs[0]!.prompt).not.toContain("linkedin:"); // LinkedIn alerts have no description
    expect(run.skipped).toBe(2);
    expect([...run.postings.keys()]).toEqual(["gotfriends:155001", "gotfriends:155002"]);
    expect(run.results.map((r) => r.score)).toEqual([80, 60]);
    expect(run.matches.map((m) => m.postingId)).toEqual(["gotfriends:155001"]);
    expect(run.errors).toEqual([]); // no "no AllJobs emails" noise
    expect(run.costUsd).toBeCloseTo(0.05);

    // The same alert again costs nothing.
    specs.length = 0;
    const again = await scoreAlerts({ ...req, sites: [...req.sites] }, { runAgent });
    expect(specs).toHaveLength(0);
    expect(again.reused).toBe(2);
    expect(JSON.parse(await readFile(path.join(process.env.DATA_DIR!, "scores.json"), "utf8"))).toHaveProperty(["gotfriends:155001"]);
  });
});

describe("hasFullDescription", () => {
  it("rejects missing, cut and very short descriptions", () => {
    const p = posting("a:1");
    expect(hasFullDescription({ ...p, description: full })).toBe(true);
    expect(hasFullDescription({ ...p, description: full + "..." })).toBe(false);
    expect(hasFullDescription({ ...p, description: full + "…" })).toBe(false);
    expect(hasFullDescription({ ...p, description: "סוג משרה: משרה מלאה" })).toBe(false);
  });
});

describe("buildReport", () => {
  const base = { period: "24 השעות האחרונות", minScore: 75, emailCount: 3, scoredCount: 10, reused: 2, costUsd: 0.31, errors: [], usedExampleCv: false };

  it("escapes posting text and keeps only web links", () => {
    const p = { ...posting("a:1"), title: `<script>x</script>`, url: "javascript:alert(1)" };
    const r = buildReport({ ...base, matches: [{ postingId: p.id, title: p.title, company: p.company, url: p.url, score: 88, reasons: ["<b>"] }], postings: new Map([[p.id, p]]) });
    expect(r.subject).toBe("1 משרה מתאימה (ציון 75+) – 24 השעות האחרונות");
    expect(r.html).toContain('dir="rtl"');
    expect(r.html).toContain("&lt;script&gt;");
    expect(r.html).not.toContain("<script>");
    expect(r.html).not.toContain("javascript:");
    expect(r.text).toContain("88  <script>x</script> | Co a:1 | תל אביב");
  });

  it("says so when nothing passed", () => {
    const r = buildReport({ ...base, matches: [], postings: new Map() });
    expect(r.subject).toBe("אין משרות עם ציון 75+ – 24 השעות האחרונות");
    expect(r.html).toContain("אף משרה לא הגיעה לציון 75");
  });
});

describe("parseSites", () => {
  it("accepts known sites only", () => {
    expect(parseSites("AllJobs, gotfriends,alljobs")).toEqual(["alljobs", "gotfriends"]);
    expect(() => parseSites("indeed")).toThrow(/--sites/);
  });
});
