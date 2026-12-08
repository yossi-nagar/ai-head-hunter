import { describe, expect, it } from "vitest";
import { searchAlerts } from "../src/alerts/gmail.js";
import { findJobId, parseAlertEmail, siteOf, type AlertEmail } from "../src/alerts/parsers.js";

// Synthetic emails shaped like real alert emails: table layout, the same job linked several
// times (logo, title, button) and links wrapped in click-tracking redirects.
const linkedin: AlertEmail = {
  messageId: "1",
  from: "LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>",
  subject: "“senior full stack”: 2 new jobs in Israel",
  date: new Date("2026-12-07T08:00:00Z"),
  text: "",
  html: `<table>
    <tr><td>
      <a href="https://www.linkedin.com/comm/jobs/view/4123456789/?trackingId=abc"><img src="logo.png"></a>
      <a href="https://www.linkedin.com/comm/jobs/view/4123456789/?trackingId=abc">Senior Full Stack Engineer</a>
      <p>Wix</p><p>Tel Aviv-Yafo, Tel Aviv District, Israel (Hybrid)</p>
      <a href="https://www.linkedin.com/comm/jobs/view/4123456789/">View job</a>
    </td></tr>
    <tr><td>
      <a href="https://www.linkedin.com/comm/jobs/view/4987654321/">Cloud Solutions Architect</a>
      <p>Monday.com</p><p>Israel (Remote)</p>
    </td></tr>
    <tr><td><a href="https://www.linkedin.com/comm/jobs/search?keywords=x">See all jobs</a></td></tr>
  </table>`,
};

const alljobs: AlertEmail = {
  messageId: "2",
  from: "AllJobs <alerts@alljobs.co.il>",
  subject: "משרות חדשות בשבילך",
  date: new Date("2026-12-07T06:00:00Z"),
  text: "",
  html: `<div>
    <a href="https://click.mailer.example/track?u=https%3A%2F%2Fwww.alljobs.co.il%2FSearch%2FUploadSingle.aspx%3FJobID%3D8861142%26src%3Dmail">מפתח/ת Full Stack בכיר/ה</a>
    <div>חברת הייטק מובילה</div><div>אור עקיבא</div><div>React, Node.js, AWS</div>
    <a href="https://click.mailer.example/track?u=https%3A%2F%2Fwww.alljobs.co.il%2FSearch%2FUploadSingle.aspx%3FJobID%3D8861142">הגשת מועמדות</a>
  </div>`,
};

const gotfriends: AlertEmail = {
  messageId: "3",
  from: "GotFriends <jobs@gotfriends.co.il>",
  subject: "משרות חמות",
  date: new Date("2026-12-06T10:00:00Z"),
  text: "",
  html: `<p><a href="https://www.gotfriends.co.il/jobslobby/software/74821/?utm_source=mail">Full Stack Developer בחברת סטארט-אפ בתחום ה-AI</a><br>סטארט-אפ בתחום ה-AI<br>ת"א והמרכז</p>`,
};

describe("alert email parsers", () => {
  it("routes by sender domain", () => {
    expect(siteOf(linkedin.from)).toBe("linkedin");
    expect(siteOf(alljobs.from)).toBe("alljobs");
    expect(siteOf("someone@gmail.com")).toBeUndefined();
  });

  it("finds job ids inside tracking redirects", () => {
    expect(findJobId("https://x.example/t?u=https%3A%2F%2Fwww.alljobs.co.il%2FSearch%2FUploadSingle.aspx%3FJobID%3D123456", "alljobs")).toBe("123456");
    expect(findJobId("https://www.linkedin.com/comm/jobs/search?keywords=x", "linkedin")).toBeUndefined();
  });

  it("parses LinkedIn: one posting per job, title/company/location, no 'View job' titles", () => {
    const jobs = parseAlertEmail(linkedin, "linkedin");
    expect(jobs.map((j) => j.id)).toEqual(["linkedin:4123456789", "linkedin:4987654321"]);
    expect(jobs[0]).toMatchObject({
      title: "Senior Full Stack Engineer",
      company: "Wix",
      location: "Tel Aviv-Yafo, Tel Aviv District, Israel (Hybrid)",
      url: "https://www.linkedin.com/jobs/view/4123456789/",
    });
  });

  it("parses AllJobs in Hebrew through a redirect", () => {
    const [job] = parseAlertEmail(alljobs, "alljobs");
    expect(job).toMatchObject({
      id: "alljobs:8861142",
      title: "מפתח/ת Full Stack בכיר/ה",
      company: "חברת הייטק מובילה",
      location: "אור עקיבא",
      url: "https://www.alljobs.co.il/Search/UploadSingle.aspx?JobID=8861142",
    });
    expect(job!.description).toContain("React");
  });

  it("parses GotFriends", () => {
    const [job] = parseAlertEmail(gotfriends, "gotfriends");
    expect(job).toMatchObject({ id: "gotfriends:74821", url: "https://www.gotfriends.co.il/jobslobby/software/74821/" });
  });
});

describe("searchAlerts", () => {
  const fake = async () => [linkedin, { ...linkedin, messageId: "1b" }, alljobs, gotfriends];

  it("merges all sites, removes repeats across daily alerts, filters by keyword", async () => {
    const all = await searchAlerts({ sites: ["linkedin", "alljobs", "gotfriends"], days: 7, maxEmails: 40, limit: 50 }, fake);
    expect(all.postings).toHaveLength(4);
    expect(all.errors).toEqual([]);

    const react = await searchAlerts({ sites: ["linkedin", "alljobs", "gotfriends"], days: 7, maxEmails: 40, query: "react", limit: 50 }, fake);
    expect(react.postings.map((p) => p.id)).toEqual(["alljobs:8861142"]);
  });

  it("reports a site with no alert emails", async () => {
    const res = await searchAlerts({ sites: ["gotfriends"], days: 7, maxEmails: 40, limit: 50 }, async () => []);
    expect(res.errors[0]?.error).toMatch(/no alert emails from gotfriends\.co\.il/);
  });
});
