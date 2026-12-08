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
  /** MCP tools the agent should not even see, so it wastes no turn on a denied call. */
  hiddenTools?: string[];
}

export interface AgentRun<T> {
  output: T;
  /** The SDK's estimate, not a bill. */
  costUsd: number;
  turns?: number;
  inputTokens?: number;
  outputTokens?: number;
}

/** A failed agent run. `code` is a short machine-readable reason, safe to log. */
export class AgentError extends Error {
  constructor(
    agent: string,
    readonly code: string,
    detail = "",
    /** Undefined when the agent died before reporting its cost. */
    readonly costUsd?: number,
  ) {
    super(`${agent}: ${code}${detail ? ` (${detail.slice(0, 300)})` : ""}`);
  }
  /** Worth a second try. Sign-in, billing, usage-limit, budget and turn-limit errors would only fail again. */
  get retryable() {
    return RETRYABLE.has(this.code);
  }
}
const RETRYABLE = new Set([
  "timeout", "process_failed", "no_output", "invalid_output", "overloaded", "server_error", "unknown",
  "error_during_execution", "error_max_structured_output_retries",
]);

const TIMEOUT_MS = 5 * 60_000;

export type RunAgent = <T>(spec: AgentSpec<T>) => Promise<AgentRun<T>>;

/** Environment for the agent process. It never needs the job-source secrets: the MCP server runs in our process. */
function agentEnv(multiTurn: boolean): Record<string, string | undefined> {
  const { GMAIL_USER, GMAIL_APP_PASSWORD, RAPIDAPI_KEY, ...env } = process.env;
  // Load MCP tools up front, and leave room for a long list of Hebrew job alerts.
  return {
    ...env,
    ENABLE_TOOL_SEARCH: "false",
    MAX_MCP_OUTPUT_TOKENS: "100000",
    // On a Claude subscription the default is a 1-hour cache, which doubles the price of new input. An agent
    // without tools makes one request and never reads the cache; the others finish within 5 minutes.
    ...(multiTurn ? { FORCE_PROMPT_CACHING_5M: "1" } : { DISABLE_PROMPT_CACHING: "1" }),
  };
}

/**
 * Run one agent to completion and return its validated output.
 * Postings are untrusted text, so agents get no built-in tools (files, shell, web) and none of the
 * user's own Claude settings or MCP servers: only the tools listed in the spec.
 */
export const runAgent: RunAgent = async (spec) => {
  const schema = z.toJSONSchema(spec.output, { target: "draft-7" }) as Record<string, unknown>;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  let apiError: string | undefined;
  const messages = query({
    prompt: spec.prompt,
    options: {
      abortController: abort,
      model: process.env.HEAD_HUNTER_MODEL || DEFAULT_MODEL,
      systemPrompt: spec.system,
      effort: spec.effort,
      maxTurns: spec.maxTurns,
      maxBudgetUsd: spec.maxBudgetUsd,
      outputFormat: { type: "json_schema", schema },
      tools: [],
      mcpServers: spec.mcpServers ?? {},
      allowedTools: spec.allowedTools ?? [],
      disallowedTools: spec.hiddenTools ?? [],
      permissionMode: "dontAsk",
      strictMcpConfig: true,
      settingSources: [],
      persistSession: false,
      env: agentEnv(!!spec.mcpServers),
    },
  });
  try {
    for await (const msg of messages) {
      if (msg.type === "assistant") apiError = msg.error;
      if (msg.type !== "result") continue;
      const costUsd = msg.total_cost_usd;
      if (msg.subtype !== "success") {
        const code = msg.subtype === "error_during_execution" ? (apiError ?? msg.subtype) : msg.subtype;
        throw new AgentError(spec.name, code, msg.errors.join("; "), costUsd);
      }
      if (msg.is_error || msg.structured_output === undefined)
        throw new AgentError(spec.name, apiError ?? (msg.stop_reason === "refusal" ? "refusal" : "no_output"), msg.result, costUsd);
      const parsed = spec.output.safeParse(msg.structured_output);
      if (!parsed.success) throw new AgentError(spec.name, "invalid_output", parsed.error.message, costUsd);
      const usage = Object.values(msg.modelUsage);
      return {
        output: parsed.data,
        costUsd,
        turns: msg.num_turns,
        inputTokens: usage.reduce((n, u) => n + u.inputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens, 0),
        outputTokens: usage.reduce((n, u) => n + u.outputTokens, 0),
      };
    }
  } catch (e) {
    if (e instanceof AgentError) throw e;
    if (abort.signal.aborted) throw new AgentError(spec.name, "timeout", `no result after ${TIMEOUT_MS / 60_000} minutes`);
    throw new AgentError(spec.name, apiError ?? "process_failed", e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
  }
  throw new AgentError(spec.name, abort.signal.aborted ? "timeout" : "process_failed", "ended without a result");
};
