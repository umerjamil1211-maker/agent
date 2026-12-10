import { z } from 'zod';

// Load server/.env when present (Node >= 20.12). Real environment variables win.
try {
  process.loadEnvFile();
} catch {
  /* no .env file: rely on the process environment */
}

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),

  OPENAI_API_KEY: optionalString,
  OPENAI_MODEL: optionalString,

  // openai = OpenAI's built-in web search (uses OPENAI_API_KEY / OPENAI_MODEL, no extra key).
  SEARCH_PROVIDER: z.enum(['tavily', 'serper', 'openai']).default('tavily'),
  SEARCH_API_KEY: optionalString,
  NCBI_API_KEY: optionalString,
  // LinkedIn connector: find each author's public profile through the search provider's index
  // (linkedin.com itself is never fetched). On by default; set LINKEDIN_LOOKUP=false to turn it off.
  LINKEDIN_LOOKUP: z
    .enum(['true', 'false', '1', '0', ''])
    .optional()
    .transform((v) => v === undefined || v === '' || v === 'true' || v === '1'),

  // Contact address published in the crawler User-Agent and sent to OpenAlex/Crossref.
  CONTACT_EMAIL: optionalString.pipe(z.email().optional()),

  // Force demo mode even when API keys exist.
  DEMO_MODE: bool,

  SMTP_HOST: optionalString,
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: bool,
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  SMTP_FROM: optionalString,

  // Names that must never appear in outreach (e.g. the "Our Authors" list on the website).
  BANNED_NAMES: optionalString,

  FIT_THRESHOLD: z.coerce.number().int().min(0).max(100).default(60),
  RECONTACT_DAYS: z.coerce.number().int().positive().default(180),
  PAGE_CACHE_DAYS: z.coerce.number().int().positive().default(7),
  MAX_FETCHES_PER_AUTHOR: z.coerce.number().int().positive().default(6),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  console.error(`Invalid environment configuration:\n${issues}`);
  process.exit(1);
}

const env = parsed.data;

export const config = {
  ...env,
  bannedNames: (env.BANNED_NAMES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  macwillAddress: '1150 NW 72nd Ave Tower 1 Ste 455 #18787, Miami, FL 33126',
  macwillSite: 'https://macwillpublishers.com',
  userAgent: `MacWillLeadAgents/1.0 (+https://macwillpublishers.com; research-contact discovery; contact: ${env.CONTACT_EMAIL ?? 'unset'})`,
};

/** Live runs need an LLM, a model and a contact address for the User-Agent. */
export function liveReadiness(): { ready: boolean; missing: string[]; warnings: string[] } {
  const missing: string[] = [];
  const warnings: string[] = [];
  if (!config.OPENAI_API_KEY) missing.push('OPENAI_API_KEY');
  if (!config.OPENAI_MODEL) missing.push('OPENAI_MODEL');
  if (!config.CONTACT_EMAIL) missing.push('CONTACT_EMAIL');
  if (config.SEARCH_PROVIDER !== 'openai' && !config.SEARCH_API_KEY) {
    warnings.push('SEARCH_API_KEY not set: faculty/department page search is disabled');
  }
  if (config.DEMO_MODE) missing.push('DEMO_MODE=true forces demo mode');
  return { ready: missing.length === 0, missing, warnings };
}
