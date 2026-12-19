// Settings from environment variables.
import { randomBytes } from 'node:crypto';
import { hashPassword } from './web/auth.js';

export function loadConfig(env = process.env, log = console) {
  const warnings = [];
  let passwordHash = env.ADMIN_PASSWORD_HASH || null;
  if (!passwordHash && env.ADMIN_PASSWORD) {
    if (env.ADMIN_PASSWORD.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters.');
    passwordHash = hashPassword(env.ADMIN_PASSWORD);
  }
  if (!passwordHash) throw new Error('Set ADMIN_PASSWORD (or ADMIN_PASSWORD_HASH, from `npm run hash-password`) to protect the dashboard.');

  let sessionSecret = env.SESSION_SECRET;
  if (!sessionSecret || sessionSecret.length < 32) {
    sessionSecret = randomBytes(32).toString('hex');
    warnings.push('SESSION_SECRET is missing or shorter than 32 characters, so a random one is used: everyone is logged out when upcheck restarts.');
  }
  if (!env.MONGO_URL) warnings.push('MONGO_URL is not set, so everything is kept in memory and lost when upcheck stops. Fine for a try-out only.');
  if (env.API_TOKEN && env.API_TOKEN.length < 24) throw new Error('API_TOKEN must be at least 24 characters.');

  const config = {
    port: Number(env.PORT || 3000),
    host: env.HOST || '0.0.0.0',
    mongoUrl: env.MONGO_URL || null,
    mongoDb: env.MONGO_DB || 'upcheck',
    passwordHash,
    sessionSecret,
    apiToken: env.API_TOKEN || null,
    timeZone: env.TIMEZONE || 'Africa/Nairobi',
    publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, '') || null,
    secureCookies: env.SECURE_COOKIES === 'true',
    concurrency: Number(env.CHECK_CONCURRENCY || 8),
    demo: env.DEMO === 'true',
  };
  new Intl.DateTimeFormat('en', { timeZone: config.timeZone }); // throws on a zone that doesn't exist
  for (const w of warnings) log.warn(`upcheck: ${w}`);
  return config;
}
