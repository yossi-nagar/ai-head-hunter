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
  /** Sender domain, used in the Gmail search and to pick the parser. */
  domain: string;
  /** Regexes that find a job id in a (possibly tracking-wrapped) link. First capture group = id. */
  jobLink: RegExp[];
  /** Canonical job URL from the id. */
  url: (id: string, href: string) => string;
}

export const SITES: Record<AlertSite, SiteConfig> = {
  linkedin: {
    domain: "linkedin.com",
    jobLink: [/linkedin\.com\/(?:comm\/)?jobs\/view\/(\d{6,})/i, /[?&]currentJobId=(\d{6,})/i],
    url: (id) => `https://www.linkedin.com/jobs/view/${id}/`,
  },
  alljobs: {
    domain: "alljobs.co.il",
    jobLink: [/alljobs\.co\.il\/.*?[?&](?:JobID|jobid|PositionID)=(\d{5,})/i, /alljobs\.co\.il\/(?:m\/)?p\/jobs\/(\d{5,})/i],
    url: (id) => `https://www.alljobs.co.il/Search/UploadSingle.aspx?JobID=${id}`,
  },
  gotfriends: {
    domain: "gotfriends.co.il",
    jobLink: [/gotfriends\.co\.il\/jobslobby\/[^/?#]+\/(\d{3,})/i, /gotfriends\.co\.il\/.*?[?&]job(?:_?id)?=(\d{3,})/i],
    url: (id, href) => {
      const m = href.match(/https?:\/\/(?:www\.)?gotfriends\.co\.il\/jobslobby\/[^/?#]+\/\d+\/?/i);
      return m ? m[0] : `https://www.gotfriends.co.il/jobslobby/?id=${id}`;
    },
  },
};

export function siteOf(from: string): AlertSite | undefined {
  const lower = from.toLowerCase();
  return (Object.keys(SITES) as AlertSite[]).find((s) => lower.includes(SITES[s].domain));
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
const NOISE = /^(view job|apply|easy apply|הגש(ת)? מועמדות|לצפייה במשרה|למשרה|צפה במשרה|actively recruiting|promoted|\d+ (applicants|connections?).*|new|חדש)$/i;

/** Turn one alert email into postings. Works on any site in SITES; needs no per-email layout knowledge. */
export function parseAlertEmail(email: AlertEmail, site: AlertSite): Posting[] {
  const root = parse(email.html || `<pre>${email.text}</pre>`);
  const byId = new Map<string, Posting>();

  for (const a of root.querySelectorAll("a")) {
    const href = a.getAttribute("href") ?? "";
    const id = findJobId(href, site);
    if (!id) continue;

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
      description: truncate(lines.slice(2).join("\n") || `From job alert: ${clean(email.subject)}`),
    });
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
