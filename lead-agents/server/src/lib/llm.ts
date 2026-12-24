import OpenAI from 'openai';
import { zodResponseFormat } from 'openai/helpers/zod';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type { z } from 'zod';
import { config } from '../config.js';
import { currentBrandId } from './brand-context.js';

let client: OpenAI | null = null;

/** True when the agents run on a local / self-hosted model (OPENAI_BASE_URL, e.g. Ollama) instead of OpenAI. */
export function isLocalLlm(): boolean {
  return Boolean(config.OPENAI_BASE_URL);
}

// ------------------------------------------------------------------ fair gate

/**
 * Every model call of every brand's run goes through one gate: at most `limit` requests are in
 * flight, the rest wait. Waiting calls are served brand by brand in turn, so one busy brand cannot
 * starve another. A local model on one GPU answers a few calls at a time far faster than twenty,
 * which only queue on the server and run into the timeout.
 */
export class FairGate {
  private active = 0;
  private readonly queues = new Map<string, (() => void)[]>();
  private readonly order: string[] = [];
  private readonly activeBy = new Map<string, number>();

  constructor(public limit: number) {}

  acquire(key: string): Promise<() => void> {
    return new Promise((resolve) => {
      const grant = () => {
        this.active += 1;
        this.activeBy.set(key, (this.activeBy.get(key) ?? 0) + 1);
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.active -= 1;
          const left = (this.activeBy.get(key) ?? 1) - 1;
          if (left > 0) this.activeBy.set(key, left);
          else this.activeBy.delete(key);
          this.next();
        });
      };
      if (this.active < this.limit && !this.order.length) return grant();
      let queue = this.queues.get(key);
      if (!queue) {
        queue = [];
        this.queues.set(key, queue);
        this.order.push(key);
      }
      queue.push(grant);
    });
  }

  private next(): void {
    while (this.active < this.limit && this.order.length) {
      const key = this.order.shift()!;
      const queue = this.queues.get(key)!;
      const grant = queue.shift()!;
      // The brand goes to the back of the line if it still has calls waiting.
      if (queue.length) this.order.push(key);
      else this.queues.delete(key);
      grant();
    }
  }

  stats(): { limit: number; active: number; waiting: number; byBrand: Record<string, { active: number; waiting: number }> } {
    const byBrand: Record<string, { active: number; waiting: number }> = {};
    for (const [key, n] of this.activeBy) byBrand[key] = { active: n, waiting: 0 };
    let waiting = 0;
    for (const [key, queue] of this.queues) {
      waiting += queue.length;
      byBrand[key] = { active: byBrand[key]?.active ?? 0, waiting: queue.length };
    }
    return { limit: this.limit, active: this.active, waiting, byBrand };
  }
}

export const llmGate = new FairGate(config.LLM_CONCURRENCY ?? (isLocalLlm() ? 3 : 8));

/** How busy the model is, for the dashboard. */
export function llmLoad() {
  return { ...llmGate.stats(), ...llmStats };
}

/**
 * fetch for the OpenAI client: takes a slot in the gate for the whole request, including a streamed
 * reply, which keeps the slot until its last token. The time limit starts once the slot is taken, so
 * waiting in line never times a call out; a call past the limit is cut and its slot freed.
 */
export function gatedFetch(limitMs: number, gate: FairGate = llmGate, baseFetch: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const release = await gate.acquire(currentBrandId() ?? 'shared');
    const controller = new AbortController();
    const callerSignal = init?.signal;
    const onCallerAbort = () => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) onCallerAbort();
    else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error(`model call took over ${Math.round(limitMs / 1000)}s`)), limitMs);
    const done = () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
      release();
    };
    let response: Response;
    try {
      response = await baseFetch(input, { ...init, signal: controller.signal });
    } catch (error) {
      done();
      throw error;
    }
    if (!response.body) {
      done();
      return response;
    }
    const reader = response.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(stream) {
        try {
          const { done: end, value } = await reader.read();
          if (end) {
            done();
            stream.close();
          } else {
            stream.enqueue(value);
          }
        } catch (error) {
          done();
          stream.error(error);
        }
      },
      cancel(reason) {
        done();
        return reader.cancel(reason);
      },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}

export function llm(): { client: OpenAI; model: string } {
  if ((!config.OPENAI_API_KEY && !config.OPENAI_BASE_URL) || !config.OPENAI_MODEL) {
    throw new Error('OPENAI_MODEL and OPENAI_API_KEY (or OPENAI_BASE_URL for a local model) must be set for live runs');
  }
  const timeout = (config.LLM_TIMEOUT_SECONDS ?? (isLocalLlm() ? 120 : 90)) * 1000;
  client ??= new OpenAI({
    // The OpenAI key goes to OpenAI only: a local / tunnelled server gets its own key (or none).
    apiKey: isLocalLlm() ? (config.LOCAL_LLM_API_KEY ?? 'local') : config.OPENAI_API_KEY,
    baseURL: config.OPENAI_BASE_URL,
    // ngrok's free tunnel shows a browser warning page unless this header is sent.
    defaultHeaders: isLocalLlm() ? { 'ngrok-skip-browser-warning': '1' } : undefined,
    // A local model through a tunnel: a stuck call is cut after LLM_TIMEOUT_SECONDS (2 minutes) and retried once, not left hanging.
    // The gate enforces that limit from the moment a call leaves the queue; the client's own timeout
    // only guards against a call that waits in line for half an hour.
    maxRetries: isLocalLlm() ? 1 : 2,
    timeout: 30 * 60_000,
    fetch: gatedFetch(timeout),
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

// ------------------------------------------------------------ structured replies

/** Answers that came back broken, and how many one repair request fixed. */
export const llmStats = { structured: 0, repaired: 0, failed: 0 };

export class StructuredReplyError extends Error {}

/** The JSON object in a model reply: drops thinking, code fences and text around the object. */
export function extractJson(text: string): unknown {
  let body = stripThinking(text).trim();
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) body = fenced[1]!.trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(body.slice(start, end + 1));
    throw new SyntaxError('the reply holds no JSON object');
  }
}

/** Why a reply does not fit the schema, in a few lines the model can act on. */
function problems(error: unknown): string {
  const issues = (error as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
  if (issues?.length) {
    return issues
      .slice(0, 8)
      .map((i) => `- ${i.path.map(String).join('.') || '(root)'}: ${i.message}`)
      .join('\n');
  }
  return `- ${error instanceof Error ? error.message : String(error)}`;
}

/** Checks a reply against the schema; returns the parsed value or the reason it does not fit. */
export function readStructured<T extends z.ZodTypeAny>(schema: T, content: string): { ok: true; value: z.infer<T> } | { ok: false; reason: string } {
  let json: unknown;
  try {
    json = extractJson(content);
  } catch (error) {
    return { ok: false, reason: problems(error) };
  }
  const result = schema.safeParse(json);
  return result.success ? { ok: true, value: result.data } : { ok: false, reason: problems(result.error) };
}

/**
 * Asks for a reply that fits `schema`. A small local model now and then sends broken JSON or leaves
 * out a field: it is shown what was wrong and asked once more before the step gives up.
 */
export async function parseStructured<T extends z.ZodTypeAny>(
  schema: T,
  name: string,
  messages: ChatCompletionMessageParam[],
): Promise<z.infer<T>> {
  const { client, model } = llm();
  const responseFormat = zodResponseFormat(schema, name);
  llmStats.structured += 1;
  let conversation = messages;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const completion = await client.chat.completions.create({ model, messages: conversation, response_format: responseFormat, ...localExtras() });
    const message = completion.choices[0]?.message;
    if (message?.refusal) throw new StructuredReplyError(`the model declined: ${message.refusal}`);
    const content = message?.content ?? '';
    const result = readStructured(schema, content);
    if (result.ok) {
      if (attempt > 0) llmStats.repaired += 1;
      return result.value;
    }
    if (attempt === 0) {
      conversation = [
        ...messages,
        { role: 'assistant', content: content.slice(0, 6000) || '(empty reply)' },
        {
          role: 'user',
          content: `That reply does not fit the required JSON format:\n${result.reason}\nSend the whole answer again as one JSON object that fits the format, with every required field and nothing else.`,
        },
      ];
      continue;
    }
    llmStats.failed += 1;
    throw new StructuredReplyError(`the model's ${name.replace(/_/g, ' ')} did not fit the format twice: ${result.reason.split('\n')[0]}`);
  }
  throw new StructuredReplyError('unreachable');
}
