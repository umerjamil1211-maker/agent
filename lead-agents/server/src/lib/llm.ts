import OpenAI from 'openai';
import { config } from '../config.js';

let client: OpenAI | null = null;

export function llm(): { client: OpenAI; model: string } {
  if (!config.OPENAI_API_KEY || !config.OPENAI_MODEL) {
    throw new Error('OPENAI_API_KEY and OPENAI_MODEL must be set for live runs');
  }
  client ??= new OpenAI({ apiKey: config.OPENAI_API_KEY, maxRetries: 2, timeout: 90_000 });
  return { client, model: config.OPENAI_MODEL };
}
