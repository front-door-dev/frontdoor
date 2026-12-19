
import type * as Beta from '@anthropic-ai/sdk/resources/beta/messages/messages';
export type AgentTool = Beta.BetaTool;
export type CreateMessage = (params: Beta.MessageCreateParamsNonStreaming) => Promise<Beta.BetaMessage>;

/** Where tool calls are executed (a browser page, a scraper...). */
export interface ToolHost {
  tools(): AgentTool[];
  call(name: string, input: unknown): Promise<{ content: string; isError?: boolean }>;
}

export interface AgentOptions {
  create: CreateMessage;
  host: ToolHost;
  task: string;
  system?: string;
  model?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxTurns?: number;
  maxTokens?: number;
  onTurn?: (turn: number, message: Beta.BetaMessage) => void;
}

export interface AgentUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface AgentResult {
  stopReason: string;
  finalText: string;
  turns: number;
  usage: AgentUsage;
  toolCalls: { name: string; input: unknown; isError: boolean }[];
  messages: Beta.BetaMessageParam[];
}

export const DEFAULT_SYSTEM =
  'You operate a web application on behalf of a user, using only the tools provided. ' +
  'A tool that is not available on the current page returns an error that lists what is available; ' +
  'call frontdoor_state to see the current page, its list items (with keys) and available tools. ' +
  'Tool results include a compact diff of what changed. Some actions need the human to approve them; ' +
  'if they decline, stop and report. When the task is done, reply with a one-line summary.';

/**
 * Manual Messages-API tool loop. Manual (not the SDK tool runner) because the
 * benchmark needs per-turn usage and a host that may wait on human approval.
 */
export async function runAgent(o: AgentOptions): Promise<AgentResult> {
  const maxTurns = o.maxTurns ?? 30;
  const tools = o.host.tools();
  const messages: Beta.BetaMessageParam[] = [{ role: 'user', content: o.task }];
  const usage: AgentUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const toolCalls: AgentResult['toolCalls'] = [];
  let turns = 0;
  let finalText = '';

  while (turns < maxTurns) {
    turns++;
    const res = await o.create({
      model: o.model ?? 'claude-opus-5-5',
      max_tokens: o.maxTokens ?? 16000,
      // Opus 5.5 defaults to medium; set explicitly so runs are comparable.
      output_config: { effort: o.effort ?? 'medium' },
      // On a policy decline, let the API re-run the request on a fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      cache_control: { type: 'ephemeral' },
      system: o.system ?? DEFAULT_SYSTEM,
      tools,
      messages,
    });
    o.onTurn?.(turns, res);
    usage.input += res.usage.input_tokens;
    usage.output += res.usage.output_tokens;
    usage.cacheRead += res.usage.cache_read_input_tokens ?? 0;
    usage.cacheWrite += res.usage.cache_creation_input_tokens ?? 0;
    finalText = res.content
      .filter((b): b is Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n');

    // Keep the whole assistant turn (thinking blocks included) unchanged.
    messages.push({ role: 'assistant', content: res.content as Beta.BetaContentBlockParam[] });
    if (res.stop_reason === 'pause_turn') continue;
    if (res.stop_reason !== 'tool_use') return { stopReason: res.stop_reason ?? 'unknown', finalText, turns, usage, toolCalls, messages };

    const results: Beta.BetaToolResultBlockParam[] = [];
    for (const block of res.content) {
      if (block.type !== 'tool_use') continue;
      let out: { content: string; isError?: boolean };
      try {
        out = await o.host.call(block.name, block.input);
      } catch (e) {
        out = { content: `Tool failed: ${(e as Error).message}`, isError: true };
      }
      toolCalls.push({ name: block.name, input: block.input, isError: !!out.isError });
      results.push({ type: 'tool_result', tool_use_id: block.id, content: out.content, is_error: !!out.isError });
    }
    messages.push({ role: 'user', content: results });
  }
  return { stopReason: 'max_turns', finalText, turns, usage, toolCalls, messages };
}
