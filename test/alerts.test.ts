import { describe, expect, it } from "vitest";
import { fairShare, searchAlerts } from "../src/alerts/gmail.js";
import { findJobId, isAccountEmail, parseAlertEmail, siteOf, type AlertEmail } from "../src/alerts/parsers.js";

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
  from: "AllJobs <Alljobs@alljob.co.il>",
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
    expect(siteOf('"Someone via LinkedIn" <invitations@linkedin.com>')).toBeUndefined();
  });

  it("recognizes password and login-code emails, but not job alerts", () => {
    for (const s of ["שיחזור סיסמה", "איפוס הסיסמא שלך", "Reset your password", "Your verification code"]) expect(isAccountEmail(s)).toBe(true);
    for (const e of [linkedin, alljobs, gotfriends]) expect(isAccountEmail(e.subject)).toBe(false);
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

  it("parses LinkedIn digest cards where a link wraps the whole card", () => {
    const card = (id: number, title: string, line: string, badge: string) => {
      const href = `https://www.linkedin.com/comm/jobs/view/${id}/?trackingId=x`;
      return `<tr><td><table><tr><td><a href="${href}"><img src="l.png"></a></td><td><a href="${href}"><table>
        <tr><td><a href="${href}">${title}</a></td></tr><tr><td><p>${line}</p></td></tr><tr><td><p>${badge}</p></td></tr>
      </table></a></td></tr></table></td></tr>`;
    };
    const html = `<table>${card(4000000001, "Senior Backend Engineer", "Acme · Tel Aviv-Yafo (Hybrid)", "5 school alumni")}
      ${card(4000000002, "Architect", "Better - Than · Herzliya", "Easy Apply")}</table>`;
    const jobs = parseAlertEmail({ ...linkedin, html }, "linkedin");
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ title: "Senior Backend Engineer", company: "Acme", location: "Tel Aviv-Yafo (Hybrid)" });
    expect(jobs[1]).toMatchObject({ title: "Architect", company: "Better - Than", location: "Herzliya" });
  });

  it.each(["div", "span"])("parses AllJobs cards where only the button is a link (%s layout)", (tag) => {
    const card = (id: number, title: string) => `<table><tr><td><${tag}>${title} </${tag}><${tag}>חברה: אינטרנט ודיגיטל </${tag}>
      <${tag}>מקום העבודה: תל אביב יפו</${tag}><br><${tag}>סוג משרה: משרה מלאה</${tag}><br><br><${tag}>Looking for React...</${tag}></td></tr>
      <tr><td><a href="https://www.alljobs.co.il/User/MailsRedirect/DailyMailRedirect_with_DL.aspx?UserID=1&JobID=${id}_99_AlertPackage&JobIDs=8000001,8000002&P=/Search/UploadSingle.aspx">לצפייה במשרה</a></td></tr></table>`;
    const html = `<div><p>שלום, להלן משרות</p>${card(8000001, "Front-End Developer (WordPress)")}${card(8000002, "Node Developer")}</div>`;
    const jobs = parseAlertEmail({ ...alljobs, html }, "alljobs");
    expect(jobs.map((j) => j.title)).toEqual(["Front-End Developer (WordPress)", "Node Developer"]);
    expect(jobs[0]).toMatchObject({
      id: "alljobs:8000001",
      company: "Unknown (אינטרנט ודיגיטל)",
      location: "תל אביב יפו",
      url: "https://www.alljobs.co.il/Search/UploadSingle.aspx?JobID=8000001",
    });
    expect(jobs[0]!.description).toContain("React");
    expect(jobs[0]!.description).not.toContain("לצפייה");
  });

  it("parses the AllJobs daily digest, where one link wraps the whole card", () => {
    const card = (id: number, title: string, company: string, region: string) =>
      `<tr><td><a href="https://www.alljobs.co.il/Search/UploadSingle.aspx?JobID=${id}"><div>${title}</div>
      <div>
        חברה: ${company}

        |

        אזור: ${region}
      </div><div>&gt;</div></a></td></tr>`;
    const html = `<table>${card(8000003, "Senior AI Developer | JAVA 6713", "אקמה מחשבים ...", "מרכז")}${card(8000004, "מפתח /ת תוכנה", "Acme", "חיפה וסביבתה")}</table>`;
    const jobs = parseAlertEmail({ ...alljobs, html }, "alljobs");
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ title: "Senior AI Developer | JAVA 6713", company: "אקמה מחשבים ...", location: "מרכז" });
    expect(jobs[1]).toMatchObject({ title: "מפתח /ת תוכנה", company: "Acme", location: "חיפה וסביבתה" });
  });

  it("reads the AllJobs description when a logo link comes before it", () => {
    const href = "https://www.alljobs.co.il/User/MailsRedirect/X.aspx?UserID=1&JobID=8000005_99_AlertPackage";
    const html = `<table><tr><td><table><tr><td><div>משרה חמה!</div><div>מפתח /ת תוכנה</div><div>חברה: Acme</div><div>מקום העבודה: חיפה</div>
      <div>סוג משרה: משרה מלאה, עבודה היברידית</div></td><td><a href="${href}"><img src="l.png"></a></td></tr></table></td></tr>
      <tr><td><div>דרוש ניסיון ב-AI...</div><a href="${href}">לצפייה במשרה</a></td></tr></table>`;
    const jobs = parseAlertEmail({ ...alljobs, html }, "alljobs");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ title: "מפתח /ת תוכנה", company: "Acme", location: "חיפה" });
    expect(jobs[0]!.description).toContain("דרוש ניסיון ב-AI");
  });

  it("takes the AllJobs description from the plain text when the HTML card only has the job type", () => {
    const href = "https://www.alljobs.co.il/User/MailsRedirect/X.aspx?UserID=1&JobID=8000008_99_AlertPackage";
    const html = `<div><div>Dev</div><div>חברה: Acme</div><div>מקום העבודה: חיפה</div><div>סוג משרה: משרה מלאה</div><a href="${href}"><img></a></div>`;
    const text = `Dev חברה: Acme מקום העבודה: חיפה סוג משרה: משרה מלאה\n\nReact and Node... לצפייה במשרה\n[${href}]\n`;
    const [job] = parseAlertEmail({ ...alljobs, html, text }, "alljobs");
    expect(job).toMatchObject({ title: "Dev", company: "Acme", description: "סוג משרה: משרה מלאה\nReact and Node..." });
  });

  it("falls back to the plain text when an AllJobs card cannot be read from the HTML", () => {
    const href = (id: number) => `https://www.alljobs.co.il/User/MailsRedirect/X.aspx?UserID=1&JobID=${id}_99_AlertPackage&JobIDs=8000006,8000007`;
    const html = [8000006, 8000007].map((id) => `<a href="${href(id)}">לצפייה במשרה</a>`).join("");
    const text = `שלום, להלן משרות\n\nמשרה חמה! Senior Full Stack Developer חברה: Ready מקום העבודה: תל אביב יפו ופתח\nתקווה סוג משרה: משרה מלאה\n\n[http://www.alljobs.co.il/l.png]\n${href(8000006)}\nWe are looking for\n\na developer... לצפייה במשרה\n[${href(8000006)}]\n\nמשרה חמה! מפתח /ת Full Stack חברה: Acme Software מקום העבודה: אשדוד סוג משרה:\nמשרה מלאה\n\nדרוש/ה מפתח/ת\nדרישות:...\nלצפייה במשרה\n[${href(8000007)}]\n`;
    const jobs = parseAlertEmail({ ...alljobs, html, text }, "alljobs");
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      title: "Senior Full Stack Developer",
      company: "Ready",
      location: "תל אביב יפו ופתח תקווה",
      description: "סוג משרה: משרה מלאה\nWe are looking for a developer...",
    });
    expect(jobs[1]).toMatchObject({
      title: "מפתח /ת Full Stack",
      company: "Acme Software",
      location: "אשדוד",
      description: "סוג משרה: משרה מלאה\nדרוש/ה מפתח/ת דרישות:...",
    });
  });

  it("parses GotFriends", () => {
    const [job] = parseAlertEmail(gotfriends, "gotfriends");
    expect(job).toMatchObject({ id: "gotfriends:74821", url: "https://www.gotfriends.co.il/jobslobby/software/74821/" });
  });

  it("parses GotFriends smart-agent cards with long descriptions and area/category links", () => {
    const base = "https://www.gotfriends.co.il/jobslobby/software";
    const card = (path: string, title: string, region: string) =>
      `<div style='border:1px solid'><br><div><a href='${base}/${path}/'>${title}</a></div><br>
      <div><strong>תיאור משרה:</strong></div><div>פיתוח Backend. ${"טקסט ארוך ".repeat(100)}</div><br>
      <div><strong>דרישות התפקיד:</strong></div><div><p>- Docker&nbsp;<br>- Microservices</p></div><br>
      <div><strong>איזור:</strong> ${region}</div><br><div><strong>מס' משרה:</strong> 1</div>
      <div><a href='${base}/${path}/'>שלחו קו"ח</a></div></div>`;
    const html = `<html><body><div><div><strong>מאיזור: </strong>חיפה והצפון</div><a href='${base}/net-developer/'>מפתח NET.</a>
      ${card("net-developer/100001", "Senior Backend בחברת סטארט-אפ בתחום ה-Cyber", 'ת"א והמרכז')}
      ${card("python-developer/100002", "Python Engineer", "חיפה והצפון")}</div></body></html>`;
    const jobs = parseAlertEmail({ ...gotfriends, html }, "gotfriends");
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      id: "gotfriends:100001",
      title: "Senior Backend בחברת סטארט-אפ בתחום ה-Cyber",
      company: "חברת סטארט-אפ בתחום ה-Cyber",
      location: 'ת"א והמרכז',
      url: `${base}/net-developer/100001/`,
    });
    expect(jobs[0]!.description).toContain("Microservices");
    expect(jobs[1]).toMatchObject({ company: "Unknown", location: "חיפה והצפון" });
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

  it("shares a limit between lists and gives unused share to the others", () => {
    expect(fairShare([[1, 2, 3, 4, 5], [10], [20, 21]], 6)).toEqual([1, 10, 20, 2, 21, 3]);
    expect(fairShare([], 5)).toEqual([]);
  });

  it("does not let one long alert crowd out the other sites", async () => {
    const links = Array.from({ length: 20 }, (_, i) => `<p><a href="https://www.gotfriends.co.il/jobslobby/software/dev/${200000 + i}/">Developer ${i}</a></p>`);
    const long = { ...gotfriends, date: new Date("2026-12-08T10:00:00Z"), html: links.join("") };
    const res = await searchAlerts({ sites: ["linkedin", "alljobs", "gotfriends"], days: 7, maxEmails: 40, limit: 6 }, async () => [long, linkedin, alljobs]);
    const count = (s: string) => res.postings.filter((p) => p.source === s).length;
    expect([count("linkedin"), count("alljobs"), count("gotfriends")]).toEqual([2, 1, 3]);
  });

  it("keeps the older copy of a repeated job when only it has a description", async () => {
    const digest = {
      ...alljobs,
      date: new Date("2026-12-08T16:00:00Z"),
      html: `<a href="https://www.alljobs.co.il/Search/UploadSingle.aspx?JobID=8861142"><div>Full Stack</div><div>חברה: Acme | אזור: חיפה</div></a>`,
    };
    const res = await searchAlerts({ sites: ["alljobs"], days: 7, maxEmails: 40, limit: 50 }, async () => [digest, alljobs]);
    expect(res.postings).toHaveLength(1);
    expect(res.postings[0]!.description).toContain("React");
    expect(res.postings[0]!.postedAt).toBe("2026-12-08T16:00:00.000Z");
    expect(res.postings[0]!.company).toBe("Acme");

    const cut = { ...digest, html: digest.html.replace("Acme", "חברת הייטק...") };
    const res2 = await searchAlerts({ sites: ["alljobs"], days: 7, maxEmails: 40, limit: 50 }, async () => [cut, alljobs]);
    expect(res2.postings[0]!.company).toBe("חברת הייטק מובילה");
  });

  it("names a hidden AllJobs employer from another alert, whichever came first", async () => {
    const href = "https://www.alljobs.co.il/Search/UploadSingle.aspx?JobID=8000009";
    const digest = (company: string) => `<a href="${href}"><div>Dev</div><div>חברה: ${company} | אזור: חיפה</div></a>`;
    const alert = `<div><div>Dev</div><div>חברה: הייטק / חומרה / תוכנה / סייבר</div><div>מקום העבודה: חיפה</div><div>סוג משרה: משרה מלאה</div><div>React</div><a href="${href}">לצפייה במשרה</a></div>`;
    const run = async (...htmls: string[]) =>
      (await searchAlerts({ sites: ["alljobs"], days: 7, maxEmails: 40, limit: 50 }, async () => htmls.map((html) => ({ ...alljobs, html })))).postings;

    expect((await run(alert))[0]!.company).toBe("Unknown (הייטק / חומרה / תוכנה / סייבר)");
    for (const name of ["Acme", "אקמה מחשבים ..."])
      for (const order of [[alert, digest(name)], [digest(name), alert]]) {
        const jobs = await run(...order);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]!.company).toBe(name);
        expect(jobs[0]!.description).toContain("React");
      }
  });

  it("reports a site with no alert emails", async () => {
    const res = await searchAlerts({ sites: ["gotfriends"], days: 7, maxEmails: 40, limit: 50 }, async () => []);
    expect(res.errors[0]?.error).toMatch(/no alert emails from gotfriends\.co\.il/);
  });
});
