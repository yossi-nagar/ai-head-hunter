import nodemailer from "nodemailer";
import type { Report } from "./report-html.js";

/** Where reports go: REPORT_TO, or your own Gmail address. */
export const reportRecipient = () => process.env.REPORT_TO || process.env.GMAIL_USER;

/**
 * Send a report through Gmail's SMTP server with the same app password that reads the alerts.
 * It only ever sends to REPORT_TO or to yourself.
 */
export async function sendReport(report: Report): Promise<string> {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "");
  const to = reportRecipient();
  if (!user || !pass || !to) throw new Error("GMAIL_USER and GMAIL_APP_PASSWORD are needed to email the report");
  const transport = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });
  try {
    await transport.sendMail({ from: `AI Head Hunter <${user}>`, to, subject: report.subject, html: report.html, text: report.text });
  } finally {
    transport.close();
  }
  return to;
}
