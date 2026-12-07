import pino from 'pino';
import { env } from '../config/env.js';

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-macwill-signature"]',
      '*.password',
      '*.pass',
      '*.token',
      '*.secret',
      '*.apiKey',
      '*.api_key',
    ],
    censor: '[redacted]',
  },
});
