// Claude Code PreToolUse hook: stops Claude from bypassing the git hooks in .githooks/.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const command = JSON.parse(readFileSync(0, "utf8")).tool_input?.command ?? "";

const block = (reason) => {
  console.error(`Blocked by scripts/claude-git-guard.mjs: ${reason} Do not work around this; ask the user.`);
  process.exit(2);
};

if (/\bgit\b/i.test(command)) {
  if (/--no-veri/i.test(command) || /\scommit\b[^|;&\n]*?\s-[a-zA-Z]*n[a-zA-Z]*(?=\s|$)/.test(command))
    block("this skips the secret check.");
  if (/core\.hookspath|GIT_CONFIG|\b(commit-tree|send-pack)\b/i.test(command)) block("this can turn off the secret check.");
  if (/\sadd\b[^|;&\n]*?\s(-[a-zA-Z]*f[a-zA-Z]*|--force)(?=\s|$)/.test(command)) block("this adds git-ignored files.");

  if (/\bgit\b[^|;&\n]*\s(commit|push)\b/i.test(command)) {
    let hooksPath = "";
    try {
      hooksPath = execFileSync("git", ["config", "core.hooksPath"], {
        cwd: process.env.CLAUDE_PROJECT_DIR,
        encoding: "utf8",
      }).trim();
    } catch {
      // not set
    }
    if (hooksPath !== ".githooks") block("the git hooks are not active. The user needs to run `npm install`.");
  }
}
