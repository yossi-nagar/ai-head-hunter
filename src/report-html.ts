import type { Posting, Result } from "./types.js";

export interface ReportInput {
  /** e.g. "24 השעות האחרונות" */
  period: string;
  matches: Result[];
  postings: Map<string, Posting>;
  minScore: number;
  emailCount: number;
  scoredCount: number;
  reused: number;
  /** Jobs left out because the email had no full description. */
  skipped?: number;
  costUsd: number;
  errors: string[];
  usedExampleCv: boolean;
}

export interface Report {
  subject: string;
  html: string;
  text: string;
}

const SITE_NAMES: Record<string, string> = { alljobs: "AllJobs", gotfriends: "GotFriends", linkedin: "LinkedIn" };

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Only http(s) links: a posting is third-party text, and a javascript: link in an email is never wanted. */
const safeUrl = (url?: string) => (url && /^https?:\/\//i.test(url) ? url : undefined);

const color = (score: number) => (score >= 85 ? "#15803d" : score >= 75 ? "#2563eb" : "#6b7280");

/** An HTML email (inline styles only, since mail apps drop <style>), plus a plain-text version. */
export function buildReport(r: ReportInput): Report {
  const n = r.matches.length;
  const subject = n
    ? `${n} ${n === 1 ? "משרה מתאימה" : "משרות מתאימות"} (ציון ${r.minScore}+) – ${r.period}`
    : `אין משרות עם ציון ${r.minScore}+ – ${r.period}`;
  const summary =
    `נקראו ${r.emailCount} מיילים, דורגו ${r.scoredCount} משרות עם תיאור מלא${r.reused ? ` (${r.reused} מהן כבר קודם)` : ""}` +
    `${r.skipped ? `, ו-${r.skipped} משרות בלי תיאור מלא דולגו` : ""}. עלות משוערת: $${r.costUsd.toFixed(2)}.`;
  const notes = [
    ...(r.usedExampleCv ? ["הדירוג נעשה מול קורות החיים לדוגמה: הוסף את שלך בקובץ data/cv.md."] : []),
    ...r.errors.map((e) => `שגיאה: ${e}`),
  ];

  const cards = r.matches.map((m) => {
    const p = r.postings.get(m.postingId);
    const url = safeUrl(m.url);
    const meta = [m.company, p?.location, p ? SITE_NAMES[p.source] ?? p.source : undefined].filter(Boolean).join(" · ");
    const title = url ? `<a href="${esc(url)}" style="color:#111827;text-decoration:none">${esc(m.title)}</a>` : esc(m.title);
    return `<tr><td style="padding:12px 0;border-bottom:1px solid #e5e7eb">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
    <td width="56" valign="top"><div style="width:48px;height:48px;border-radius:24px;background:${color(m.score)};color:#fff;font:bold 18px/48px Arial,sans-serif;text-align:center">${m.score}</div></td>
    <td valign="top" style="font:15px/1.5 Arial,sans-serif;color:#111827">
      <div style="font-weight:bold;font-size:16px">${title}</div>
      <div style="color:#6b7280;font-size:13px">${esc(meta)}</div>
      <ul style="margin:6px 0 0;padding-inline-start:18px;color:#374151;font-size:14px">${m.reasons.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      ${url ? `<div style="margin-top:6px"><a href="${esc(url)}" style="color:#2563eb;font-size:13px">למשרה ←</a></div>` : ""}
    </td>
  </tr></table>
</td></tr>`;
  });

  const html = `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;background:#f3f4f6">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" dir="rtl"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" style="max-width:640px;background:#fff;border-radius:8px" cellspacing="0" cellpadding="0"><tr><td style="padding:20px 24px">
  <h1 style="margin:0 0 4px;font:bold 20px Arial,sans-serif;color:#111827">${esc(subject)}</h1>
  <p style="margin:0 0 8px;font:13px Arial,sans-serif;color:#6b7280">${esc(summary)}</p>
  ${notes.map((x) => `<p style="margin:0 0 4px;font:13px Arial,sans-serif;color:#b45309">${esc(x)}</p>`).join("")}
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${cards.join("\n") || `<tr><td style="padding:16px 0;font:14px Arial,sans-serif;color:#374151">אף משרה לא הגיעה לציון ${r.minScore}.</td></tr>`}</table>
</td></tr></table>
</td></tr></table>
</body></html>`;

  const text = [
    subject,
    summary,
    ...notes,
    "",
    ...r.matches.map((m) => {
      const p = r.postings.get(m.postingId);
      return [`${m.score}  ${m.title} | ${m.company}${p?.location ? ` | ${p.location}` : ""}`, ...m.reasons.map((x) => `   - ${x}`), `   ${m.url ?? ""}`].join("\n");
    }),
  ].join("\n");

  return { subject, html, text };
}
