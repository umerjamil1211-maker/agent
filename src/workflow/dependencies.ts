import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { setTimeout as sleep } from 'node:timers/promises';
import { env } from '../config/env.js';
import { type Usage } from '../agents/contracts.js';
import { getCheckpointer } from '../agents/checkpointer.js';
import { createAiSpecialists } from '../agents/ai-specialists.js';
import { createOpenAiSpecialists } from '../agents/openai-specialists.js';
import { createWorkflowClient } from '../crm/workflow.js';
import { ProviderHttp } from '../providers/http.js';
import { createResearcher } from '../providers/research.js';
import { WorkflowBlocked, type WorkflowStore } from './store.js';
import { loadCompanyPolicy } from './policy.js';
import type { WorkflowRuntimeDeps } from './runtime.js';

export { loadCompanyPolicy };

export interface AiProviderConfig { provider: 'anthropic' | 'openai'; apiKey: string; model: string; }
export interface AiProviderSelection {
  provider?: string;
  anthropicApiKey?: string; anthropicModel?: string;
  openaiApiKey?: string; openaiModel?: string;
}
/** The named provider must be fully configured; a missing or unknown provider never falls back. */
export function resolveAiProvider(selection: AiProviderSelection): AiProviderConfig {
  const provider = (selection.provider ?? 'anthropic').trim().toLowerCase();
  if (provider !== 'anthropic' && provider !== 'openai') throw new WorkflowBlocked('ai_provider_unsupported');
  const apiKey = provider === 'anthropic' ? selection.anthropicApiKey : selection.openaiApiKey;
  const model = provider === 'anthropic' ? selection.anthropicModel : selection.openaiModel;
  if (!apiKey?.trim() || !model?.trim()) throw new WorkflowBlocked(`${provider}_configuration_missing`);
  return { provider, apiKey: apiKey.trim(), model: model.trim() };
}

export function productionDependencies(store: WorkflowStore): WorkflowRuntimeDeps {
  async function acquire(provider: string): Promise<void> {
    await store.reserve(`provider:${provider}:${new Date().toISOString().slice(0, 10)}`, 1, env.PROVIDER_DAILY_REQUEST_CAP);
    for (let i = 0; i < 10; i++) {
      try {
        // Shared across workers. PubMed stays below its unauthenticated 3/sec cap.
        await store.reserve(`rate:${provider}:${Math.floor(Date.now() / 1000)}`, 1, provider === 'pubmed' ? 2 : 3);
        return;
      } catch (error) {
        if (!(error instanceof WorkflowBlocked)) throw error;
        await sleep(1000 - Date.now() % 1000 + 10);
      }
    }
    throw new WorkflowBlocked('provider_rate_limit');
  }
  const researcher = createResearcher({ http: new ProviderHttp({ acquire }), openAlexKey: env.OPENALEX_API_KEY });
  return {
    async discover(request) {
      const policy = loadCompanyPolicy(env.COMPANY_POLICY_JSON);
      if (request.countries.some((country) => !policy.countries.includes(country))) throw new WorkflowBlocked('country_not_approved');
      if (!env.OPENALEX_API_KEY) throw new WorkflowBlocked('openalex_credentials_missing');
      return researcher.discover(request);
    },
    async dependencies(eventId, savedPolicy) {
      const current = loadCompanyPolicy(env.COMPANY_POLICY_JSON);
      const policy = savedPolicy ?? current;
      if (!env.CRM_BASE_URL) throw new WorkflowBlocked('crm_url_missing');
      const crm = createWorkflowClient();
      const ai = () => {
        const chosen = resolveAiProvider({
          provider: env.AI_PROVIDER,
          anthropicApiKey: env.ANTHROPIC_API_KEY, anthropicModel: env.ANTHROPIC_MODEL,
          openaiApiKey: env.OPENAI_API_KEY, openaiModel: env.OPENAI_MODEL,
        });
        // One bucket per day, shared by reserve and settle so an unused estimate can
        // be returned to the same counter it was taken from.
        const aiBucket = `ai:${new Date().toISOString().slice(0, 10)}`;
        const shared = {
          model: chosen.model,
          reserve: (tokens: number) => store.reserve(aiBucket, tokens, env.AI_DAILY_TOKEN_CAP),
          settle: (reserved: number, used: number) => store.release(aiBucket, Math.max(0, reserved - used)),
          recordUsage: async (usage: Usage) => {
            await store.db.query('INSERT INTO workflow_usage(event_id,model,input_tokens,output_tokens) VALUES($1,$2,$3,$4)',
              [eventId, usage.model, usage.inputTokens, usage.outputTokens]);
          },
        };
        // One bounded attempt here; the durable task owns retries and token reservations.
        if (chosen.provider === 'openai') {
          return createOpenAiSpecialists({ ...shared, client: new OpenAI({ apiKey: chosen.apiKey, maxRetries: 0, timeout: 60000 }) });
        }
        return createAiSpecialists({ ...shared, client: new Anthropic({ apiKey: chosen.apiKey, maxRetries: 0, timeout: 60000 }) });
      };
      return {
        policy, crm, checkpointer: getCheckpointer(),
        async researcher(seed) {
          if (seed.leadId) {
            const saved = await crm.profile(seed.leadId);
            if (saved.candidate) return saved.candidate;
          }
          if (!env.OPENALEX_API_KEY) throw new WorkflowBlocked('openalex_credentials_missing');
          return researcher.research(seed);
        },
        analyst: (candidate, p) => ai().analyze(candidate, p),
        outreach: (candidate, analysis, p, previous) => ai().compose(candidate, analysis, p, previous),
      };
    },
  };
}
