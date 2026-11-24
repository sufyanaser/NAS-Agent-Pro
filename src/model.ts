import type { ModelConfig } from './types.js';

export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
export interface ChatMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string }
export interface ToolSpec { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }
export interface ModelClient { complete(messages: ChatMessage[], tools: ToolSpec[], signal: AbortSignal): Promise<ChatMessage> }

/** Chat-completions client for any OpenAI-compatible endpoint: a cloud provider, Ollama, LM Studio, llama.cpp or vLLM. */
export function openAiCompatibleClient(config: ModelConfig): ModelClient {
  return {
    async complete(messages, tools, signal) {
      const key = config.apiKeyEnv ? process.env[config.apiKeyEnv] : undefined;
      if (config.apiKeyEnv && !key) throw new Error(`Environment variable ${config.apiKeyEnv} is not set`);
      let lastError: unknown;
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        signal.throwIfAborted();
        try {
          const reply = await fetch(`${config.baseUrl}/chat/completions`, {
            method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
            headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
            body: JSON.stringify({ model: config.model, messages, tools, tool_choice: 'auto' }),
          });
          if (reply.status === 429 || reply.status >= 500) throw new Error(`Model endpoint answered ${reply.status}`);
          if (!reply.ok) throw Object.assign(new Error(`Model endpoint refused the request (${reply.status})`), { fatal: true });
          const data = await reply.json() as { choices?: { message?: ChatMessage }[] };
          const message = data.choices?.[0]?.message;
          if (!message) throw new Error('Model endpoint returned no message');
          return { role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls };
        } catch (error) {
          if (signal.aborted || (error as { fatal?: boolean }).fatal) throw error;
          lastError = error;
          await new Promise((resolve) => setTimeout(resolve, 1_000 * 2 ** (attempt - 1)));
        }
      }
      throw lastError instanceof Error ? lastError : new Error('Model request failed');
    },
  };
}

export interface ModelStatus { name: string; baseUrl: string; model: string; kind: 'local' | 'cloud'; reachable: boolean; modelListed: boolean | null; available: string[]; error?: string }

const isLocal = (baseUrl: string): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname);

/** Asks every configured endpoint which models it serves. Nothing is assumed about an endpoint that does not answer. */
export async function discoverModels(configs: ModelConfig[], signal?: AbortSignal): Promise<ModelStatus[]> {
  return Promise.all(configs.map(async (config): Promise<ModelStatus> => {
    const base: ModelStatus = { name: config.name, baseUrl: config.baseUrl, model: config.model, kind: isLocal(config.baseUrl) ? 'local' : 'cloud', reachable: false, modelListed: null, available: [] };
    const key = config.apiKeyEnv ? process.env[config.apiKeyEnv] : undefined;
    if (config.apiKeyEnv && !key) return { ...base, error: `environment variable ${config.apiKeyEnv} is not set` };
    try {
      const reply = await fetch(`${config.baseUrl}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {},
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000) });
      if (!reply.ok) return { ...base, error: `HTTP ${reply.status}` };
      const data = await reply.json() as { data?: { id?: unknown }[] };
      const available = (data.data ?? []).map((entry) => String(entry.id ?? '')).filter(Boolean);
      return { ...base, reachable: true, available: available.slice(0, 200), modelListed: available.length > 0 ? available.includes(config.model) : null };
    } catch (error) { return { ...base, error: error instanceof Error ? error.message : String(error) }; }
  }));
}

/**
 * One client over several endpoints. Order is the config order unless `preferred` names one to try first.
 * An endpoint that fails is skipped for a minute, so a dead local server costs one failed call, not one per step.
 */
export function modelRouter(configs: ModelConfig[], options: { preferred?: string; log?: (message: string) => void; client?: (config: ModelConfig) => ModelClient } = {}): ModelClient & { last(): string | undefined } {
  if (configs.length === 0) throw new Error('No model is configured');
  const ordered = [...configs].sort((a, b) => Number(b.name === options.preferred) - Number(a.name === options.preferred));
  if (options.preferred && ordered[0]!.name !== options.preferred) throw new Error(`Model "${options.preferred}" is not configured`);
  const clients = new Map(ordered.map((config) => [config.name, (options.client ?? openAiCompatibleClient)(config)]));
  const coolingUntil = new Map<string, number>();
  let last: string | undefined;
  return {
    last: () => last,
    async complete(messages, tools, signal) {
      const errors: string[] = [];
      const ready = ordered.filter((config) => (coolingUntil.get(config.name) ?? 0) <= Date.now());
      for (const config of ready.length > 0 ? ready : ordered) {
        try {
          const reply = await clients.get(config.name)!.complete(messages, tools, signal);
          last = config.name;
          return reply;
        } catch (error) {
          if (signal.aborted) throw error;
          const reason = error instanceof Error ? error.message : String(error);
          errors.push(`${config.name}: ${reason}`);
          coolingUntil.set(config.name, Date.now() + 60_000);
          options.log?.(`model ${config.name} failed (${reason}); trying the next one`);
        }
      }
      throw new Error(`Every configured model failed. ${errors.join(' | ')}`);
    },
  };
}
