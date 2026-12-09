import { parse, type HTMLElement } from "node-html-parser";
import type { AlertSite, Posting } from "../types.js";
import { fixMojibake, truncate } from "../sources/text.js";

/** One email as the parser needs it. */
export interface AlertEmail {
  messageId: string;
  from: string;
  subject: string;
  date?: Date;
  html: string;
  text: string;
}

interface SiteConfig {
  /** Sender addresses or domains, used in the Gmail search and to pick the parser. */
  senders: string[];
  /** Regexes that find a job id in a (possibly tracking-wrapped) link. First capture group = id. */
  jobLink: RegExp[];
  /** Canonical job URL from the id. */
  url: (id: string, href: string) => string;
}

export const SITES: Record<AlertSite, SiteConfig> = {
  linkedin: {
    // Only saved-search alerts: linkedin.com also sends invitations, messages and other non-job email.
    senders: ["jobalerts-noreply@linkedin.com"],
    jobLink: [/linkedin\.com\/(?:comm\/)?jobs\/view\/(\d{6,})/i, /[?&]currentJobId=(\d{6,})/i],
    url: (id) => `https://www.linkedin.com/jobs/view/${id}/`,
  },
  alljobs: {
    // Alerts come from Alljobs@alljob.co.il (no "s" in the domain), while the site is alljobs.co.il.
    senders: ["alljob.co.il", "alljobs.co.il"],
    jobLink: [/alljobs?\.co\.il\/.*?[?&](?:JobID|jobid|PositionID)=(\d{5,})/i, /alljobs?\.co\.il\/(?:m\/)?p\/jobs\/(\d{5,})/i],
    url: (id) => `https://www.alljobs.co.il/Search/UploadSingle.aspx?JobID=${id}`,
  },
  gotfriends: {
    senders: ["gotfriends.co.il"],
    // /jobslobby/<area>/<category>/<id>/ (the category is sometimes missing)
    jobLink: [/gotfriends\.co\.il\/jobslobby\/(?:[^/?#]+\/){1,2}(\d{3,})/i, /gotfriends\.co\.il\/.*?[?&]job(?:_?id)?=(\d{3,})/i],
    url: (id, href) => {
      const m = href.match(/https?:\/\/(?:www\.)?gotfriends\.co\.il\/jobslobby\/(?:[^/?#]+\/){1,2}\d+\/?/i);
      return m ? m[0] : `https://www.gotfriends.co.il/jobslobby/?id=${id}`;
    },
  },
};

/** Password resets and login codes from the same senders. Never read into results or the inspect tool. */
export const isAccountEmail = (subject: string) =>
  /סיסמ|קוד (?:אימות|כניסה|חד)|password|passcode|(?:verification|security|login|one-time) code/i.test(subject);

export function siteOf(from: string): AlertSite | undefined {
  const lower = from.toLowerCase();
  return (Object.keys(SITES) as AlertSite[]).find((s) => SITES[s].senders.some((d) => lower.includes(d)));
}

/**
 * Email links are usually wrapped in click-tracking redirects. Try the raw href, then every
 * URL-decoded layer of it (up to 3), so a job link hidden inside `?u=https%3A%2F%2F...` is still found.
 */
export function findJobId(href: string, site: AlertSite): string | undefined {
  let candidate = href;
  for (let i = 0; i < 4; i++) {
    for (const re of SITES[site].jobLink) {
      const m = candidate.match(re);
      if (m?.[1]) return m[1];
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(candidate);
    } catch {
      return undefined;
    }
    if (decoded === candidate) return undefined;
    candidate = decoded;
  }
  return undefined;
}

const clean = (s: string) => fixMojibake(s.replace(/ /g, " ").replace(/[ \t]+/g, " ").trim());

/** Text lines of the smallest block around the link that also holds the company / location. */
function contextLines(a: HTMLElement, title: string): string[] {
  let node: HTMLElement | null = a;
  let best: string[] = [];
  for (let depth = 0; depth < 6 && node; depth++) {
    node = node.parentNode as HTMLElement | null;
    if (!node || !("structuredText" in node)) break;
    const text = node.structuredText ?? "";
    if (text.length > 800) break; // climbed into the whole email
    best = text.split("\n").map(clean).filter(Boolean);
    if (best.length >= 3) break;
  }
  return best.filter((l) => l !== title);
}

/** Lines in alert emails that are UI, not job data. */
const NOISE = /^(view job|apply|easy apply|הגש(ת)? מועמדות|שלחו קו["״]ח|לצפייה במשרה|למשרה|צפה במשרה|actively recruiting|promoted|\d+ (applicants|connections?).*|new|חדש)$/i;

/** Ends the placeholder description of a posting whose email only has a title, company and location. */
const NO_DESCRIPTION = "(the email has no description)";
export const hasDescription = (p: Posting) => !p.description.endsWith(NO_DESCRIPTION);

/** Shorter than this, a description cannot say what the job needs. */
const MIN_FULL_DESCRIPTION = 200;
/**
 * The email holds the whole job description: not missing, not cut off with "...", and long enough to judge.
 * LinkedIn alerts have no descriptions and AllJobs alerts cut them at about 140 characters; GotFriends sends full ones.
 */
export const hasFullDescription = (p: Posting) =>
  hasDescription(p) && !/(?:\.\.\.|…)\s*$/.test(p.description) && p.description.trim().length >= MIN_FULL_DESCRIPTION;

/** AllJobs puts the industry in the company field when the employer is hidden: "כללי", "הייטק / חומרה / תוכנה / סייבר". */
const INDUSTRY = /^(?:כללי|אחר|אינטרנט ודיגיטל|[א-ת ]+(?: \/ [א-ת ]+)+)$/;
const alljobsCompany = (name = "") => {
  const company = name.trim();
  if (!company) return "Unknown";
  return INDUSTRY.test(company) ? `Unknown (${company})` : company;
};
/** False when the employer is hidden or its name is cut off ("..."). */
export const hasFullCompany = (p: Posting) => !/^Unknown(?: \(|$)|\.\.\.$/.test(p.company);

type Card = Pick<Posting, "title" | "company" | "location" | "description">;

/** Read a job card from its text lines, or undefined if these lines are not a whole card. */
const CARD_READERS: Record<AlertSite, (lines: string[], linkText: string) => Card | undefined> = {
  // "<title>" / "<company> · <location>" / badges. The email has no job description.
  linkedin: (lines) => {
    const i = lines.findIndex((l) => l.includes(" · "));
    if (i < 1) return undefined;
    const line = lines[i]!;
    const dot = line.lastIndexOf(" · ");
    return {
      title: lines[i - 1]!,
      company: line.slice(0, dot).trim(),
      location: line.slice(dot + 3).trim(),
      description: `From a LinkedIn job alert ${NO_DESCRIPTION}`,
    };
  },

  // Two layouts. Daily digest: "<title>" / "חברה: <company> | אזור: <region>", all inside one link, no description.
  // Instant alert: "<title> חברה: <company> מקום העבודה: <city> סוג משרה: <type> <description>". Only the button is a link.
  alljobs: (lines) => {
    const text = lines.join("\n");
    const digest = text.match(/(?:^|\n)([^\n]+)\nחברה:\s*([^\n]*?)\s*\|\s*אזור:\s*([^\n]*)/);
    if (digest)
      return {
        title: digest[1]!,
        company: alljobsCompany(digest[2]),
        location: digest[3] || "Israel",
        description: `From an AllJobs daily digest ${NO_DESCRIPTION}`,
      };
    const m = text.match(/^([\s\S]*?)מקום העבודה:\s*([\s\S]*?)\s*(?:(סוג משרה:[\s\S]*)|\n([\s\S]*)|$)$/);
    if (!m) return undefined;
    const [head = "", company = ""] = m[1]!.split("חברה:");
    const title = head.trim().split("\n").pop()!.trim();
    if (!title) return undefined;
    return {
      title,
      company: alljobsCompany(company),
      location: m[2]!.trim() || "Israel",
      description: (m[3] ?? m[4] ?? "").replace(/\s*לצפייה במשרה\s*$/, ""),
    };
  },

  // Labelled description, requirements and region. The agency hides the employer's name; the title
  // only describes it ("... בחברת סטארט-אפ").
  gotfriends: (lines, linkText) => {
    const region = lines.findIndex((l) => l.startsWith("איזור:"));
    if (region < 0 || !linkText || NOISE.test(linkText)) return undefined;
    return {
      title: linkText,
      company: linkText.match(/ ב((?:חברת|סטארט).*)$/)?.[1] ?? "Unknown",
      location: lines[region]!.slice("איזור:".length).trim() || "Israel",
      description: lines.slice(0, region).filter((l) => l !== linkText).join("\n"),
    };
  },
};

/** Climb from a job link to the smallest block its site's reader understands, without leaving that job's card. */
function readCard(a: HTMLElement, id: string, site: AlertSite): Card | undefined {
  for (let node: HTMLElement | null = a; node; node = node.parentNode as HTMLElement | null) {
    const ids = node.querySelectorAll("a").map((l) => findJobId(l.getAttribute("href") ?? "", site));
    if (ids.some((other) => other && other !== id)) return undefined;
    const lines = (node.structuredText ?? "").split("\n").map(clean).filter(Boolean);
    const card = CARD_READERS[site](lines, clean(a.text));
    if (card) return card;
  }
  return undefined;
}

/**
 * AllJobs instant alert from the email's plain text, for a job whose HTML card could not be read in full.
 * "<title> חברה: .. מקום העבודה: .. סוג משרה: ..", blank line, description, then the button's URL.
 */
function alljobsFromText(text: string, id: string): Card | undefined {
  const all = text.replace(/\r\n/g, "\n");
  const button = [...all.matchAll(/[?&]JobID=(\d+)/gi)].filter((m) => m[1] === id).pop();
  if (!button) return undefined;
  const before = all.slice(0, button.index);
  const label = before.lastIndexOf("מקום העבודה:");
  if (label < 0) return undefined;
  const block = before.slice(before.lastIndexOf("\n\n", label) + 1);
  if ([...block.matchAll(/[?&]JobID=(\d+)/gi)].some((m) => m[1] !== id)) return undefined; // another job's card
  const m = block
    .replace(/\[?https?:\/\/\S*/g, "")
    .match(/^([\s\S]*?)חברה:([\s\S]*?)מקום העבודה:([\s\S]*?)סוג משרה:([\s\S]*?)\n\n([\s\S]*)$/);
  if (!m) return undefined;
  const [title, company, location, type, body] = m.slice(1).map((s) => clean(s.replace(/\s+/g, " ")));
  const name = title!.replace(/^משרה חמה!\s*/, "");
  if (!name) return undefined;
  return {
    title: name,
    company: alljobsCompany(company),
    location: location || "Israel",
    description: `סוג משרה: ${type}\n${body!.replace(/\s*לצפייה במשרה$/, "")}`.trim(),
  };
}

/** Turn one alert email into postings. Uses the site's known card layout, else guesses from the text around the link. */
export function parseAlertEmail(email: AlertEmail, site: AlertSite): Posting[] {
  const root = parse(email.html || `<pre>${email.text}</pre>`);
  const byId = new Map<string, Posting>();
  const fromCard = new Set<string>();

  for (const a of root.querySelectorAll("a")) {
    const href = a.getAttribute("href") ?? "";
    const id = findJobId(href, site);
    if (!id || fromCard.has(id)) continue;

    const card = readCard(a, id, site);
    if (card) {
      // A logo link can sit in a smaller block that lacks the description, so let a later text link replace it.
      if (clean(a.text)) fromCard.add(id);
      byId.set(id, { ...blank(site, id, href, email), ...card, description: truncate(card.description) });
      continue;
    }

    const title = clean(a.text);
    const existing = byId.get(id);
    // The same job is usually linked several times (logo, title, button). Keep the longest real title.
    if (!title || NOISE.test(title) || title.length < 3) {
      if (!existing) byId.set(id, blank(site, id, href, email));
      continue;
    }
    if (existing && existing.title.length >= title.length && existing.title !== "(untitled)") continue;

    const lines = contextLines(a, title).filter((l) => !NOISE.test(l));
    byId.set(id, {
      id: `${site}:${id}`,
      source: site,
      title,
      company: lines[0] ?? "Unknown",
      location: lines[1] ?? "Israel",
      url: SITES[site].url(id, href),
      postedAt: email.date?.toISOString(),
      description: truncate(lines.slice(2).join("\n") || `From job alert: ${clean(email.subject)} ${NO_DESCRIPTION}`),
    });
  }
  if (site === "alljobs")
    for (const [id, p] of byId) {
      const incomplete = p.title === "(untitled)" || /^סוג משרה:[^\n]*$/.test(p.description);
      const card = incomplete ? alljobsFromText(email.text, id) : undefined;
      if (card) byId.set(id, { ...p, ...card, description: truncate(card.description) });
    }
  return [...byId.values()].filter((p) => p.title !== "(untitled)");
}

function blank(site: AlertSite, id: string, href: string, email: AlertEmail): Posting {
  return {
    id: `${site}:${id}`,
    source: site,
    title: "(untitled)",
    company: "Unknown",
    location: "Israel",
    url: SITES[site].url(id, href),
    postedAt: email.date?.toISOString(),
    description: "",
  };
}
