import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { parse } from "node-html-parser";
import type { AlertSite, Posting } from "../types.js";
import { matchesFilters } from "../sources/text.js";
import { parseAlertEmail, siteOf, SITES, type AlertEmail } from "./parsers.js";

/**
 * Gmail over IMAP with an app password (Google Account → Security → 2-Step Verification → App passwords).
 * The mailbox is opened read-only: this code can never delete, move or mark emails.
 */
export function gmailUnavailable(): string | undefined {
  if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD)
    return "GMAIL_USER and GMAIL_APP_PASSWORD are not set (see README → Job-alert emails)";
  return undefined;
}

async function withAllMail<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user: process.env.GMAIL_USER!, pass: process.env.GMAIL_APP_PASSWORD!.replace(/\s+/g, "") },
    logger: false,
  });
  await client.connect();
  try {
    // "All Mail" has a localized name (e.g. in a Hebrew Gmail UI), so find it by its special-use flag.
    const boxes = await client.list();
    const allMail = boxes.find((b) => b.specialUse === "\\All")?.path ?? "INBOX";
    const lock = await client.getMailboxLock(allMail, { readOnly: true });
    try {
      return await fn(client);
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
}

/** Fetch alert emails from the given sites, newest first. Uses Gmail's own search syntax (X-GM-RAW). */
export async function fetchAlertEmails(sites: AlertSite[], days: number, maxEmails: number): Promise<AlertEmail[]> {
  const from = sites.map((s) => SITES[s].domain).join(" OR ");
  return withAllMail(async (client) => {
    const uids = (await client.search({ gmraw: `from:(${from}) newer_than:${days}d` }, { uid: true })) || [];
    const newest = uids.sort((a, b) => b - a).slice(0, maxEmails);
    if (!newest.length) return [];

    const emails: AlertEmail[] = [];
    for await (const msg of client.fetch(newest, { source: true }, { uid: true })) {
      if (!msg.source) continue;
      const parsed = await simpleParser(msg.source);
      emails.push({
        messageId: parsed.messageId ?? String(msg.uid),
        from: parsed.from?.text ?? "",
        subject: parsed.subject ?? "",
        date: parsed.date,
        html: typeof parsed.html === "string" ? parsed.html : "",
        text: parsed.text ?? "",
      });
    }
    return emails.sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0));
  });
}

export interface AlertSearch {
  sites: AlertSite[];
  days: number;
  maxEmails: number;
  query?: string;
  limit: number;
}

export interface AlertResult {
  postings: Posting[];
  emails: { site: string; subject: string; date?: string; jobsFound: number }[];
  errors: { source: string; error: string }[];
}

export async function searchAlerts(req: AlertSearch, fetchEmails = fetchAlertEmails): Promise<AlertResult> {
  const emails = await fetchEmails(req.sites, req.days, req.maxEmails);
  const seen = new Set<string>();
  const postings: Posting[] = [];
  const summary: AlertResult["emails"] = [];
  const errors: AlertResult["errors"] = [];

  for (const email of emails) {
    const site = siteOf(email.from);
    if (!site) continue;
    let jobs: Posting[] = [];
    try {
      jobs = parseAlertEmail(email, site);
    } catch (e) {
      errors.push({ source: `${site}: ${email.subject}`, error: (e as Error).message });
    }
    summary.push({ site, subject: email.subject, date: email.date?.toISOString(), jobsFound: jobs.length });
    for (const p of jobs) {
      // The same job shows up in several daily alerts; keep the newest.
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      if (matchesFilters(p, { query: req.query })) postings.push(p);
    }
  }
  for (const site of req.sites)
    if (!summary.some((e) => e.site === site))
      errors.push({ source: site, error: `no alert emails from ${SITES[site].domain} in the last ${req.days} days` });

  return { postings: postings.slice(0, req.limit), emails: summary, errors };
}

/** Raw view of recent alert emails, for writing or fixing a site parser. */
export async function inspectAlerts(site: AlertSite, days: number, max: number) {
  const emails = await fetchAlertEmails([site], days, max);
  return emails.map((e) => {
    const links = parse(e.html)
      .querySelectorAll("a")
      .map((a) => ({ text: a.text.replace(/\s+/g, " ").trim().slice(0, 80), href: (a.getAttribute("href") ?? "").slice(0, 300) }))
      .filter((l) => l.href.startsWith("http"))
      .slice(0, 40);
    return {
      from: e.from,
      subject: e.subject,
      date: e.date?.toISOString(),
      text: e.text.slice(0, 3000),
      links,
      parsedJobs: parseAlertEmail(e, site).length,
    };
  });
}
