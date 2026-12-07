import { loadEnvFile } from 'node:process';
import { z } from 'zod';

// Node 20.12+ loads .env without a dependency. A missing file is fine (CI, Docker).
try {
  loadEnvFile();
} catch {
  // rely on the real environment
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z
    .string()
    .min(1)
    .refine((value) => value.startsWith('postgres://') || value.startsWith('postgresql://'), {
      message: 'DATABASE_URL must start with postgres:// or postgresql://',
    }),

  REDIS_URL: z
    .string()
    .min(1)
    .refine((value) => value.startsWith('redis://') || value.startsWith('rediss://'), {
      message: 'REDIS_URL must start with redis:// or rediss://',
    }),

  // Shared with the Laravel developer. Used to verify inbound CRM events.
  CRM_EVENT_SECRET: z.string().min(16, 'CRM_EVENT_SECRET must be at least 16 characters'),

  // Outbound CRM API access. Not required for the Phase 1 day-one check.
  CRM_BASE_URL: z.string().min(1).optional(),
  CRM_API_TOKEN: z.string().min(1).optional(),

  // Bearer token for the human approval endpoint. Left unset, that endpoint
  // refuses every request rather than defaulting to something guessable.
  APPROVAL_API_TOKEN: z.string().min(16).optional(),

  // Phase 2
  OPENALEX_API_KEY: z.string().min(1).optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),

  // Phase 3
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().optional(),
  IMAP_HOST: z.string().min(1).optional(),
  IMAP_PORT: z.coerce.number().int().optional(),
  MAILBOX_USER: z.string().min(1).optional(),
  MAILBOX_PASS: z.string().min(1).optional(),
});

export type Env = z.infer<typeof envSchema>;

// Fail at boot rather than in the middle of a worker job.
export const env: Env = envSchema.parse(process.env);
