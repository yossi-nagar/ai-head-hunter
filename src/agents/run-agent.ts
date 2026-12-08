import { query, type EffortLevel, type McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export const DEFAULT_MODEL = "claude-opus-5-5";

export interface AgentSpec<T> {
  /** Shown in errors and progress, e.g. "matcher". */
  name: string;
  system: string;
  prompt: string;
  output: z.ZodType<T>;
  effort: EffortLevel;
  maxTurns: number;
  maxBudgetUsd: number;
  mcpServers?: Record<string, McpServerConfig>;
  /** Full names, e.g. mcp__jobs__fetch_postings. Every other tool is denied. */
  allowedTools?: string[];
}

export interface AgentRun<T> {
  output: T;
  /** The SDK's estimate, not a bill. */
  costUsd: number;
}

export type RunAgent = <T>(spec: AgentSpec<T>) => Promise<AgentRun<T>>;

/** Environment for the agent process. It never needs the job-source secrets: the MCP server runs in our process. */
function agentEnv(): Record<string, string | undefined> {
  const { GMAIL_USER, GMAIL_APP_PASSWORD, RAPIDAPI_KEY, ...env } = process.env;
  // Load MCP tools up front, and leave room for a long list of Hebrew job alerts.
  return { ...env, ENABLE_TOOL_SEARCH: "false", MAX_MCP_OUTPUT_TOKENS: "100000" };
}

/**
 * Run one agent to completion and return its validated output.
 * Postings are untrusted text, so agents get no built-in tools (files, shell, web) and none of the
 * user's own Claude settings or MCP servers: only the tools listed in the spec.
 */
export const runAgent: RunAgent = async (spec) => {
  const schema = z.toJSONSchema(spec.output, { target: "draft-7" }) as Record<string, unknown>;
  for await (const msg of query({
    prompt: spec.prompt,
    options: {
      model: process.env.HEAD_HUNTER_MODEL || DEFAULT_MODEL,
      systemPrompt: spec.system,
      effort: spec.effort,
      maxTurns: spec.maxTurns,
      maxBudgetUsd: spec.maxBudgetUsd,
      outputFormat: { type: "json_schema", schema },
      tools: [],
      mcpServers: spec.mcpServers ?? {},
      allowedTools: spec.allowedTools ?? [],
      permissionMode: "dontAsk",
      strictMcpConfig: true,
      settingSources: [],
      persistSession: false,
      env: agentEnv(),
    },
  })) {
    if (msg.type !== "result") continue;
    if (msg.subtype !== "success") throw new Error(`${spec.name}: ${msg.subtype} ${msg.errors.join("; ")}`.trim());
    if (msg.is_error || msg.structured_output === undefined)
      throw new Error(`${spec.name}: no valid output. ${msg.result.slice(0, 300)}`);
    return { output: spec.output.parse(msg.structured_output), costUsd: msg.total_cost_usd };
  }
  throw new Error(`${spec.name}: ended without a result`);
};
