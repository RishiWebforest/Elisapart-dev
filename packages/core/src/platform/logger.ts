// Structured JSON logs to stdout. Every line carries the request or job context (requestId, userId…).
// Never log secrets: the redact list covers the usual carriers at any depth we use.
import { pino } from 'pino';
import { currentContext } from './context';

const secretKeys = ['password', 'newPassword', 'pin', 'token', 'secret', 'cookie', 'authorization', 'challenge', 'otp'];

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { service: process.env.SERVICE_NAME ?? 'elisapart' },
  mixin: () => ({ ...currentContext() }),
  redact: {
    paths: [
      ...secretKeys,
      ...secretKeys.map((key) => `*.${key}`),
      'req.headers.cookie',
      'req.headers.authorization',
      'credential.response',
      '*.credential.response',
    ],
    censor: '[redacted]',
  },
});
