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

function newClient(): ImapFlow {
  return new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user: process.env.GMAIL_USER!, pass: process.env.GMAIL_APP_PASSWORD!.replace(/\s+/g, "") },
    logger: false,
  });
}

/** "All Mail" has a localized name (e.g. in a Hebrew Gmail UI), so find it by its special-use flag. */
async function allMailPath(client: ImapFlow): Promise<string> {
  const boxes = await client.list();
  return boxes.find((b) => b.specialUse === "\\All")?.path ?? "INBOX";
}

async function withAllMail<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = newClient();
  await client.connect();
  try {
    const lock = await client.getMailboxLock(await allMailPath(client), { readOnly: true });
    try {
      return await fn(client);
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
}

const gmailFrom = (sites: AlertSite[]) => `from:(${sites.flatMap((s) => SITES[s].senders).join(" OR ")})`;

/** Download and parse emails by UID. Skips account emails (password resets, login codes). */
async function readEmails(client: ImapFlow, uids: number[]): Promise<AlertEmail[]> {
  if (!uids.length) return [];
  const emails: AlertEmail[] = [];
  for await (const msg of client.fetch(uids, { source: true }, { uid: true })) {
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
      const uids = (await client.search({ gmraw: `${gmailFrom([site])} newer_than:${days}d` }, { uid: true })) || [];
      uidsBySite.push(uids.sort((a, b) => b - a));
    }
    return readEmails(client, fairShare(uidsBySite, maxEmails));
  });
}

/** Every alert email from these sites received in the last `hours` hours. */
export async function fetchRecentAlertEmails(sites: AlertSite[], hours: number, max = 500): Promise<AlertEmail[]> {
  const since = Date.now() - hours * 3_600_000;
  // Gmail searches whole days; the exact cut is made on each email's date.
  const emails = await fetchAlertEmails(sites, Math.ceil(hours / 24), max);
  return emails.filter((e) => (e.date?.getTime() ?? 0) >= since);
}

/** Where the watcher stopped, so it can catch up after a restart. UIDs are only valid with the same uidValidity. */
export interface WatchState {
  uidValidity: string;
  lastUid: number;
}

export interface WatchOptions {
  sites: AlertSite[];
  /** Called with each new batch of alert emails. The watcher waits for it before checking again. */
  onEmails: (emails: AlertEmail[]) => Promise<void>;
  state?: WatchState;
  saveState: (s: WatchState) => Promise<void>;
  /** Emails older than this are not caught up on after a restart. */
  catchUpHours?: number;
  /** Emails older than this are skipped (default 24). */
  maxAgeHours?: number;
  /** Check this often even without a push from Gmail. */
  pollMs?: number;
  signal?: AbortSignal;
  log?: (line: string) => void;
}

/**
 * Watch Gmail for new alert emails: IMAP IDLE pushes new mail at once, and a slow poll covers a missed push.
 * Read-only, like everything here. Reconnects after network errors until `signal` aborts.
 */
export async function watchAlertEmails(o: WatchOptions): Promise<void> {
  const log = o.log ?? (() => {});
  let state = o.state;
  for (let failures = 0; !o.signal?.aborted; ) {
    const client = newClient();
    try {
      await client.connect();
      const lock = await client.getMailboxLock(await allMailPath(client), { readOnly: true });
      try {
        const box = client.mailbox;
        if (!box) throw new Error("mailbox did not open");
        const uidValidity = String(box.uidValidity);
        if (state?.uidValidity !== uidValidity) {
          // First start, or Gmail renumbered the mailbox: start from now, catching up on recent alerts only.
          state = { uidValidity, lastUid: Number(box.uidNext) - 1 };
          if (o.catchUpHours) {
            const recent = (await client.search({ gmraw: `${gmailFrom(o.sites)} newer_than:${Math.ceil(o.catchUpHours / 24)}d` }, { uid: true })) || [];
            const since = Date.now() - o.catchUpHours * 3_600_000;
            const catchUp = (await readEmails(client, recent)).filter((e) => (e.date?.getTime() ?? 0) >= since);
            if (catchUp.length) await o.onEmails(catchUp).catch((e) => log(`Alert handling failed: ${(e as Error).message}`));
          }
          await o.saveState(state);
        }
        log(`Watching ${o.sites.join(", ")} alerts (from UID ${state.lastUid + 1})`);
        failures = 0;

        const closed = new Promise<void>((resolve) => client.once("close", resolve));
        // Only recent emails: after a long stop, old alerts are not worth scoring.
        const since = () => Date.now() - (o.maxAgeHours ?? 24) * 3_600_000;
        let checking = Promise.resolve();
        const check = () =>
          (checking = checking.then(async () => {
            const found = (await client.search({ uid: `${state!.lastUid + 1}:*`, gmraw: gmailFrom(o.sites) }, { uid: true })) || [];
            // "N:*" always matches the newest message, even below N.
            const uids = found.filter((u) => u > state!.lastUid).sort((a, b) => a - b);
            if (!uids.length) return;
            const emails = (await readEmails(client, uids)).filter((e) => (e.date?.getTime() ?? 0) >= since());
            // A failed report is logged and not retried: a retry could fail and cost money again and again.
            if (emails.length) await o.onEmails(emails).catch((e) => log(`Alert handling failed: ${(e as Error).message}`));
            state = { uidValidity, lastUid: Math.max(state!.lastUid, ...uids) };
            await o.saveState(state);
          }));
        // A failed check closes the connection; the loop below reconnects and tries the same emails again.
        let failed: unknown;
        const run = () => check().catch((e) => { failed ??= e; client.close(); });
        client.on("exists", run);
        const timer = setInterval(run, o.pollMs ?? 5 * 60_000);
        const stop = () => client.close();
        o.signal?.addEventListener("abort", stop, { once: true });
        try {
          await run();
          await closed;
        } finally {
          clearInterval(timer);
          o.signal?.removeEventListener("abort", stop);
        }
        if (failed) throw failed;
      } finally {
        lock.release();
      }
    } catch (e) {
      if (o.signal?.aborted) break;
      log(`Gmail watch error: ${(e as Error).message}`);
    } finally {
      await client.logout().catch(() => undefined);
    }
    if (o.signal?.aborted) break;
    // Back off after repeated failures: 10 s, 20 s, ... up to 5 minutes.
    failures++;
    const wait = Math.min(300_000, 10_000 * failures);
    log(`Reconnecting in ${wait / 1000} s...`);
    await new Promise((r) => setTimeout(r, wait));
  }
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
