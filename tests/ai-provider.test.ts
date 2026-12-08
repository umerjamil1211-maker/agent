import { describe, expect, it } from 'vitest';
import { resolveAiProvider } from '../src/workflow/dependencies.js';

const anthropic = { anthropicApiKey: 'a-key', anthropicModel: 'claude-sonnet-4-6' };
const openai = { openaiApiKey: 'o-key', openaiModel: 'gpt-6.2-sol' };

describe('AI provider selection', () => {
  it('defaults to Anthropic when no provider is named', () => {
    expect(resolveAiProvider({ ...anthropic, ...openai })).toEqual({ provider: 'anthropic', apiKey: 'a-key', model: 'claude-sonnet-4-6' });
  });
  it('uses OpenAI only when it is named explicitly', () => {
    expect(resolveAiProvider({ provider: 'openai', ...anthropic, ...openai })).toEqual({ provider: 'openai', apiKey: 'o-key', model: 'gpt-6.2-sol' });
  });
  it('fails closed when the chosen provider has no key or no model', () => {
    expect(() => resolveAiProvider({ provider: 'openai', ...anthropic, openaiModel: 'gpt-6.2-sol' })).toThrow('openai_configuration_missing');
    expect(() => resolveAiProvider({ provider: 'openai', ...anthropic, openaiApiKey: 'o-key' })).toThrow('openai_configuration_missing');
    expect(() => resolveAiProvider({ ...openai })).toThrow('anthropic_configuration_missing');
  });
  it('never falls back to another provider when the named one is unusable', () => {
    expect(() => resolveAiProvider({ provider: 'openai', ...anthropic })).toThrow('openai_configuration_missing');
  });
  it('rejects an unknown provider name instead of guessing', () => {
    expect(() => resolveAiProvider({ provider: 'gemini', ...anthropic, ...openai })).toThrow('ai_provider_unsupported');
  });
  it('treats a blank credential as missing rather than sending it', () => {
    expect(() => resolveAiProvider({ provider: 'openai', ...anthropic, openaiApiKey: '   ', openaiModel: 'gpt-6.2-sol' })).toThrow('openai_configuration_missing');
    expect(() => resolveAiProvider({ anthropicApiKey: '', anthropicModel: 'claude-sonnet-4-6' })).toThrow('anthropic_configuration_missing');
  });
});
