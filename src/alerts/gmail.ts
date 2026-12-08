import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { parse } from "node-html-parser";
import type { AlertSite, Posting } from "../types.js";
import { matchesFilters } from "../sources/text.js";
import { hasDescription, hasFullCompany, isAccountEmail, parseAlertEmail, siteOf, SITES, type AlertEmail } from "./parsers.js";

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

/** Take up to `limit` items, one from each list in turn, so a long list cannot crowd out the others. */
export function fairShare<T>(lists: T[][], limit: number): T[] {
  const longest = Math.max(0, ...lists.map((l) => l.length));
  const picked: T[] = [];
  for (let i = 0; i < longest && picked.length < limit; i++)
    for (const list of lists) if (i < list.length && picked.length < limit) picked.push(list[i]!);
  return picked;
}

/** Fetch alert emails, newest first, with `maxEmails` shared fairly between the sites. Uses Gmail's own search syntax (X-GM-RAW). */
export async function fetchAlertEmails(sites: AlertSite[], days: number, maxEmails: number): Promise<AlertEmail[]> {
  return withAllMail(async (client) => {
    const uidsBySite: number[][] = [];
    for (const site of sites) {
      const from = SITES[site].senders.join(" OR ");
      const uids = (await client.search({ gmraw: `from:(${from}) newer_than:${days}d` }, { uid: true })) || [];
      uidsBySite.push(uids.sort((a, b) => b - a));
    }
    const newest = fairShare(uidsBySite, maxEmails);
    if (!newest.length) return [];

    const emails: AlertEmail[] = [];
    for await (const msg of client.fetch(newest, { source: true }, { uid: true })) {
      if (!msg.source) continue;
      const parsed = await simpleParser(msg.source);
      if (isAccountEmail(parsed.subject ?? "")) continue;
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
  const byId = new Map<string, Posting>();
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
      // The same job shows up in several alerts. Keep the newest, unless only an older one has a description.
      const newer = byId.get(p.id);
      if (!newer) {
        byId.set(p.id, p);
        continue;
      }
      const best = !hasDescription(newer) && hasDescription(p) ? p : newer;
      // AllJobs digests often name the employer where the alert only gives an industry, but cut long names ("...").
      // Prefer a full name, then a cut one, then "Unknown (<industry>)".
      const names = [newer, p];
      const named = names.find(hasFullCompany) ?? names.find((x) => !x.company.startsWith("Unknown")) ?? newer;
      byId.set(p.id, { ...best, company: named.company, postedAt: newer.postedAt });
    }
  }
  for (const site of req.sites)
    if (!summary.some((e) => e.site === site))
      errors.push({ source: site, error: `no alert emails from ${SITES[site].senders.join(" / ")} in the last ${req.days} days` });

  const matches = [...byId.values()].filter((p) => matchesFilters(p, { query: req.query }));
  const postings = fairShare(req.sites.map((s) => matches.filter((p) => p.source === s)), req.limit);
  postings.sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""));
  return { postings, emails: summary, errors };
}

/** Raw view of recent alert emails, for writing or fixing a site parser. */
export async function inspectAlerts(site: AlertSite, days: number, max: number, skip = 0) {
  const emails = (await fetchAlertEmails([site], days, skip + max)).slice(skip);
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
