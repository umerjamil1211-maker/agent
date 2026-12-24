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
  // Any OpenAI-compatible server instead of OpenAI, e.g. Ollama: http://<laptop-ip>:11434/v1
  // (OPENAI_MODEL is then the local model name, e.g. qwen3:8b; no API key is needed).
  OPENAI_BASE_URL: optionalString,
  // Key for that server (llama-server --api-key). OPENAI_API_KEY is never sent to a non-OpenAI server.
  LOCAL_LLM_API_KEY: optionalString,
  // Model calls in flight at once across every brand's run (more wait in a fair queue).
  // Empty: 3 for a local model, 8 for OpenAI.
  LLM_CONCURRENCY: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(32).optional()),
  // Seconds one model call may take before it is cut and retried once. Empty: 120 for a local model, 90 for OpenAI.
  // Raise it for a slow local model (experts on the CPU read long prompts at ~20 tokens/s).
  LLM_TIMEOUT_SECONDS: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(10).max(1800).optional()),

  // openai = OpenAI's built-in web search (uses OPENAI_API_KEY / OPENAI_MODEL, no extra key; not with OPENAI_BASE_URL).
  // searxng = your own free SearXNG instance at SEARXNG_URL (no key, no cost).
  SEARCH_PROVIDER: z.enum(['tavily', 'serper', 'openai', 'searxng']).default('tavily'),
  SEARCH_API_KEY: optionalString,
  // Serper backup key: used automatically when SEARCH_API_KEY runs out of credits or is refused.
  SEARCH_API_KEY_2: optionalString,
  SEARXNG_URL: optionalString,
  NCBI_API_KEY: optionalString,
  // Free key from openalex.org/settings/api: its own daily budget instead of one shared by every user on this IP.
  OPENALEX_API_KEY: optionalString,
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
  // Extra fetches the researcher may spend only while the author's phone is still missing:
  // the email is usually found in the first sources, the phone needs its own budget.
  MAX_PHONE_FETCHES: z.coerce.number().int().min(0).default(5),
  // Sub-agents per agent (how many authors each agent works on at the same time). A run can pick
  // its own researcher count from the dashboard; this is the default.
  // Lead scout sub-agents: source searches (topic x OpenAlex / Crossref / PubMed) run this many at once.
  SCOUT_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(4),
  RESEARCH_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(4),
  PHONE_CONCURRENCY: z.coerce.number().int().min(0).max(10).default(3),
  ANALYST_CONCURRENCY: z.coerce.number().int().min(1).max(6).default(2),
  OUTREACH_CONCURRENCY: z.coerce.number().int().min(1).max(6).default(2),
  // Time limit per author for the Phone hunter. PHONE_CONCURRENCY=0 turns the Phone hunter off
  // (the researcher then hunts the phone itself, as before).
  PHONE_MAX_SECONDS: z.coerce.number().int().min(20).default(90),
  // Time limit per author: after it the researcher keeps what it found and moves on.
  ENRICH_MAX_SECONDS: z.coerce.number().int().min(30).default(120),
  // An author with no published email or phone is not searched again for this many days.
  NO_CONTACT_RETRY_DAYS: z.coerce.number().int().min(0).default(30),
  // Dashboard sign-in. When the users table is empty, the first start creates this account.
  ADMIN_EMAIL: optionalString.pipe(z.email().optional()),
  ADMIN_PASSWORD: optionalString,
  // How long a sign-in lasts: "keep me signed in" sessions, and ordinary ones.
  SESSION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  SESSION_HOURS: z.coerce.number().int().min(1).max(168).default(12),

  // Logo shown at the top of every outreach email (HTML part). Empty = no logo.
  EMAIL_LOGO_URL: z.string().default('https://macwillpublishers.com/assets/img/resource/logo%20of%20Macwill%20Publishers%202.webp'),

  // LinkedIn app (developer.linkedin.com → My apps) for connecting brands' LinkedIn accounts.
  LINKEDIN_CLIENT_ID: optionalString,
  LINKEDIN_CLIENT_SECRET: optionalString,
  // Must be listed under the app's Auth → Authorized redirect URLs, exactly.
  LINKEDIN_REDIRECT_URL: z.string().default('http://localhost:4000/api/social/linkedin/callback'),
  // LinkedIn REST API version (YYYYMM). LinkedIn retires each version after about a year.
  LINKEDIN_API_VERSION: z.string().regex(/^\d{6}$/).default('202610'),
  // true once LinkedIn approved the app for the Community Management API: the agent then also posts
  // as the company page and answers comments on its posts.
  LINKEDIN_PAGES: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // Meta app (developers.facebook.com → My apps) for "Continue with Facebook": connects a brand's
  // Facebook Page, the Instagram account linked to it, and its ad account in one sign-in.
  META_APP_ID: optionalString,
  META_APP_SECRET: optionalString,
  // Must be listed under the app's Facebook Login → Settings → Valid OAuth Redirect URIs, exactly.
  META_REDIRECT_URL: z.string().default('http://localhost:4000/api/marketing/meta/callback'),
  // Graph API version the sign-in and new connections use.
  META_API_VERSION: z.string().regex(/^v\d{1,2}\.\d$/).default('v21.0'),
  // Permissions asked for at sign-in, comma separated. Empty = posts, inbox, Instagram and ads.
  META_SCOPES: optionalString,
  // Where the browser goes back to after connecting an account. Empty = the first CORS_ORIGIN.
  DASHBOARD_URL: optionalString,
  // How often new comments and messages are fetched and drafted (0 = only when "Check now" is pressed).
  INBOX_SYNC_MINUTES: z.coerce.number().int().min(0).max(1440).default(10),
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
  if (!config.OPENAI_API_KEY && !config.OPENAI_BASE_URL) missing.push('OPENAI_API_KEY (or OPENAI_BASE_URL for a local model)');
  if (!config.OPENAI_MODEL) missing.push('OPENAI_MODEL');
  if (!config.CONTACT_EMAIL) missing.push('CONTACT_EMAIL');
  if (config.SEARCH_PROVIDER === 'openai' && config.OPENAI_BASE_URL) {
    warnings.push('SEARCH_PROVIDER=openai needs OpenAI itself: with a local model use searxng or serper. Web search is disabled');
  } else if (config.SEARCH_PROVIDER === 'searxng' && !config.SEARXNG_URL) {
    warnings.push('SEARXNG_URL not set: web search is disabled');
  } else if ((config.SEARCH_PROVIDER === 'tavily' || config.SEARCH_PROVIDER === 'serper') && !config.SEARCH_API_KEY) {
    warnings.push('SEARCH_API_KEY not set: faculty/department page search is disabled');
  }
  if (config.DEMO_MODE) missing.push('DEMO_MODE=true forces demo mode');
  return { ready: missing.length === 0, missing, warnings };
}
