#!/usr/bin/env node
// Blocks commits and pushes that contain secrets or personal data. Run by the hooks in .githooks/.
// Findings never print the matched text, only where it is.
//
//   node scripts/check-secrets.mjs staged            staged changes + commit identity
//   node scripts/check-secrets.mjs message <file>    commit message
//   node scripts/check-secrets.mjs push <remote>     commits about to be pushed (refs on stdin)
//   node scripts/check-secrets.mjs all               full history + staged changes
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const git = (...args) =>
  execFileSync("git", ["-c", "core.quotePath=false", ...args], { encoding: "utf8", maxBuffer: 1024 ** 3 });
const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const root = git("rev-parse", "--show-toplevel").trim();

// --- Rules -----------------------------------------------------------------

const BLOCKED_FILES = [
  [/(^|\/)\.env(?!\.example$)(\.[^/]*)?$/i, "environment file"],
  [/^data\/(?!cv\.example\.md$)[^/]*(cv|resume)[^/]*$/i, "personal CV"],
  [/^data\/results\//i, "job search results"],
  [/\.(pem|key|p12|pfx|jks|keystore|kdbx)$|(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i, "key file"],
  [/(^|\/)(\.claude\.json|\.credentials\.json|claude_desktop_config\.json|settings\.local\.json|\.npmrc|\.netrc)$/i, "file that can hold credentials"],
  [/\.(pdf|docx?|xlsx?|log|sqlite3?|db|zip)$/i, "document, log, database or archive"],
];

const SECRETS = [
  [/[0-9a-z]{10}msh[0-9a-z]{15}p[0-9a-z]{6}jsn[0-9a-z]{12}/i, "RapidAPI key"],
  [/\bsk-[A-Za-z0-9_-]{20,}/, "Anthropic/OpenAI key"],
  [/\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/, "GitHub token"],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/, "AWS access key"],
  [/\bAIza[0-9A-Za-z_-]{35}/, "Google API key"],
  [/\bxox[abeoprs]-[A-Za-z0-9-]{10,}/, "Slack token"],
  [/\b[rs]k_live_[A-Za-z0-9]{16,}/, "Stripe key"],
  [/\bnpm_[A-Za-z0-9]{36}/, "npm token"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY/, "private key"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./, "JWT"],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@"'`]+:[^\s/@"'`${}<>]+@/i, "password in URL"],
];

// Skipped for package-lock.json, which is full of hashes.
const ALLOWED_EMAIL = /@(users\.noreply\.github\.com|([a-z0-9-]+\.)*example\.(com|org|net))$|^(noreply@(anthropic|github)\.com|git@github\.com|(jobalerts-noreply|invitations)@linkedin\.com|alljobs@alljob\.co\.il)$/i;
const CREDENTIAL = /(?:key|secret|token|passw(?:or)?d|pwd|authorization)["'`]?\s*[:=]\s*["'`]?(?:bearer\s+)?([A-Za-z0-9_\-/+=.]{16,})/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const PHONE = /(?<![\w.])(?:\+\d{1,3}[-. ()]*(?:\d[-. ()]*){7,11}\d|0(?:5\d|7\d|[23489])[- ]?\d{3}[- ]?\d{4})(?![\w.])/g;
const CARD = /(?<![\w-])\d{4}([ -]?)\d{4}\1\d{4}\1\d{4}(?![\w-])/g;
const ISRAELI_ID = /(?<![\w.-])\d{9}(?![\w.-])/g;
const HOME_PATH = /(?:[A-Za-z]:[\\/]+Users|\/Users|\/home)[\\/]+(?!you\b|user\b|username\b|runner\b|node\b)[A-Za-z0-9._-]+/i;

const luhn = (digits) =>
  [...digits].reverse().reduce((sum, d, i) => {
    const n = Number(d) * (i % 2 ? 2 : 1);
    return sum + (n > 9 ? n - 9 : n);
  }, 0) % 10 === 0;

const matches = (text, re) => [...text.matchAll(re)];

function genericRules(text) {
  const found = [];
  if (matches(text, CREDENTIAL).some(([, v]) => /\d/.test(v) && /[a-z]/i.test(v) && !v.startsWith("process.env")))
    found.push("possible credential");
  if (matches(text, EMAIL).some(([v]) => !ALLOWED_EMAIL.test(v))) found.push("email address");
  if (PHONE.test(text)) found.push("phone number");
  PHONE.lastIndex = 0;
  if (matches(text, CARD).some(([v]) => luhn(v.replace(/\D/g, "")))) found.push("payment card number");
  if (matches(text, ISRAELI_ID).some(([v]) => luhn(v))) found.push("possible Israeli ID number");
  if (HOME_PATH.test(text)) found.push("home folder path");
  return found;
}

// --- Your real private values, read locally at scan time and never stored in the repo ---

const normalize = (text) => text.toLowerCase().replace(/\s+/g, " ").trim();

function privateValues() {
  const values = new Map();
  const add = (value, label, min = 8) => {
    const v = normalize(String(value ?? ""));
    if (v.length >= min) values.set(v, label);
  };

  for (const line of read(path.join(root, ".env")).split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?[\w.]+\s*=\s*["']?(.*?)["']?\s*$/);
    if (m) add(m[1], "value from your .env");
  }

  const claudeConfig = read(path.join(homedir(), ".claude.json"));
  if (claudeConfig) {
    const config = JSON.parse(claudeConfig);
    for (const scope of [config, ...Object.values(config.projects ?? {})])
      for (const server of Object.values(scope.mcpServers ?? {}))
        for (const [name, value] of Object.entries(server.env ?? {}))
          if (/key|token|secret|pass/i.test(name)) add(value, "key from your Claude Code config");
  }

  const example = normalize(read(path.join(root, "data/cv.example.md")));
  for (const line of read(path.join(root, "data/cv.md")).split(/\r?\n/))
    if (!example.includes(normalize(line))) add(line, "line from your CV", 40);

  const terms = path.resolve(root, git("rev-parse", "--git-common-dir").trim(), "private-terms.txt");
  for (const line of read(terms).split(/\r?\n/)) if (!line.startsWith("#")) add(line, "term from your private list", 3);

  return [...values];
}

// --- Scanning --------------------------------------------------------------

const findings = new Set();
const privates = privateValues();

function scanText(text, where, { generic = true } = {}) {
  const report = (label) => findings.add(`${where}: ${label}`);
  for (const [re, label] of SECRETS) if (re.test(text)) report(label);
  const normalized = normalize(text);
  for (const [value, label] of privates) if (normalized.includes(value)) report(label);
  if (generic) genericRules(text).forEach(report);
}

function scanDiff(command, prefix = "") {
  const options = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
  const names = git(...command, ...options, "--name-only", "-z", "--diff-filter=d").split("\0").filter(Boolean);
  for (const name of names) {
    for (const [re, label] of BLOCKED_FILES) if (re.test(name)) findings.add(`${prefix}${name}: ${label}`);
    scanText(name, `${prefix}${name} (file name)`);
  }

  const diff = git(...command, ...options, "-p", "-U0", "--src-prefix=a/", "--dst-prefix=b/", "--diff-filter=d");
  let file = "";
  let line = 0;
  let inHunk = false;
  for (const row of diff.split("\n")) {
    if (row.startsWith("diff --git ")) {
      inHunk = false;
      file = row.slice(row.lastIndexOf(" b/") + 3);
    } else if (row.startsWith("@@ ")) {
      inHunk = true;
      line = Number(row.match(/\+(\d+)/)[1]);
    } else if (!inHunk && row.startsWith("+++ b/")) {
      file = row.slice(6).replace(/\t$/, "");
    } else if (!inHunk && row.startsWith("Binary files ")) {
      findings.add(`${prefix}${file}: binary file, contents can't be checked`);
    } else if (inHunk && row.startsWith("+")) {
      scanText(row.slice(1), `${prefix}${file}:${line++}`, { generic: path.posix.basename(file) !== "package-lock.json" });
    }
  }
}

function scanIdentity(email, where) {
  if (!ALLOWED_EMAIL.test(email)) findings.add(`${where}: commit email is not a GitHub no-reply address`);
}

function scanStaged() {
  scanDiff(["diff", "--cached"]);
  for (const who of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"])
    scanIdentity(git("var", who).match(/<(.*)>/)?.[1] ?? "", who);
}

function scanCommits(revisions) {
  for (const sha of new Set(git("rev-list", ...revisions).split("\n").filter(Boolean))) {
    const prefix = `${sha.slice(0, 7)} `;
    const [author, committer, ...message] = git("show", "-s", "--format=%ae%n%ce%n%B", sha).split("\n");
    scanIdentity(author, `${prefix}author`);
    scanIdentity(committer, `${prefix}committer`);
    for (const row of message) scanText(row, `${prefix}commit message`);
    scanDiff(["show", "--format=", "--diff-merges=first-parent", sha], prefix);
  }
}

const [mode, arg] = process.argv.slice(2);
if (mode === "staged") {
  scanStaged();
} else if (mode === "message") {
  for (const row of readFileSync(arg, "utf8").split("\n")) if (!row.startsWith("#")) scanText(row, "commit message");
} else if (mode === "push") {
  for (const ref of readFileSync(0, "utf8").split("\n").filter(Boolean)) {
    const [, sha, remoteRef] = ref.split(" ");
    if (/^0+$/.test(sha)) continue; // deleting a remote branch
    scanText(remoteRef, "branch or tag name");
    scanCommits([sha, "--not", `--remotes=${arg}`]);
  }
} else if (mode === "all") {
  scanCommits(["--all"]);
  scanStaged();
} else {
  console.error("Usage: check-secrets.mjs staged | message <file> | push <remote> | all");
  process.exit(2);
}

if (findings.size) {
  console.error("\nBLOCKED: possible secrets or personal data (values hidden):\n");
  for (const finding of findings) console.error(`  - ${finding}`);
  console.error("\nRemove them and try again. If a real key was already pushed, revoke it first.\n");
  process.exit(1);
}
if (mode === "all") console.log("No secrets or personal data found.");
