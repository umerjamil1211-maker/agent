import OpenAI from 'openai';
import { config } from '../config.js';

let client: OpenAI | null = null;

/** True when the agents run on a local / self-hosted model (OPENAI_BASE_URL, e.g. Ollama) instead of OpenAI. */
export function isLocalLlm(): boolean {
  return Boolean(config.OPENAI_BASE_URL);
}

export function llm(): { client: OpenAI; model: string } {
  if ((!config.OPENAI_API_KEY && !config.OPENAI_BASE_URL) || !config.OPENAI_MODEL) {
    throw new Error('OPENAI_MODEL and OPENAI_API_KEY (or OPENAI_BASE_URL for a local model) must be set for live runs');
  }
  client ??= new OpenAI({
    // The OpenAI key goes to OpenAI only: a local / tunnelled server gets its own key (or none).
    apiKey: isLocalLlm() ? (config.LOCAL_LLM_API_KEY ?? 'local') : config.OPENAI_API_KEY,
    baseURL: config.OPENAI_BASE_URL,
    // ngrok's free tunnel shows a browser warning page unless this header is sent.
    defaultHeaders: isLocalLlm() ? { 'ngrok-skip-browser-warning': '1' } : undefined,
    // A local model through a tunnel: a stuck call is cut after 2 minutes and retried once, not left hanging.
    maxRetries: isLocalLlm() ? 1 : 2,
    timeout: isLocalLlm() ? 120_000 : 90_000,
  });
  return { client, model: config.OPENAI_MODEL };
}

/**
 * Extra request fields for a local model: switch off Qwen-style "thinking", which makes every call
 * several times slower and adds nothing to tool use, scoring or drafting. Spread into each request.
 */
export function localExtras(): Record<string, unknown> {
  return isLocalLlm() ? { chat_template_kwargs: { enable_thinking: false } } : {};
}

/** Reasoning models served locally may print their thinking in the reply: keep only the answer. */
export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '').trim();
}
