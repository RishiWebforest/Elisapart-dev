// Structured JSON logs. Never log secrets: the redact list covers the usual carriers.
import { pino } from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { service: process.env.SERVICE_NAME ?? 'elisapart' },
  redact: {
    paths: ['*.password', '*.pin', '*.token', '*.secret', '*.cookie', '*.authorization', 'req.headers.cookie', 'req.headers.authorization'],
    censor: '[redacted]',
  },
});
