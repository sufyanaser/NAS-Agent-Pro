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
