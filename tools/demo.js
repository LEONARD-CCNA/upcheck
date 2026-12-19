#!/usr/bin/env node
// `npm run demo`: upcheck with a made-up business and 90 days of history, kept in memory. No setup needed: if
// ADMIN_PASSWORD isn't set, a one-off password is made up and printed.
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { start } from '../src/server.js';

const env = { ...process.env, DEMO: 'true' };
delete env.MONGO_URL;
let made = null;
if (!env.ADMIN_PASSWORD && !env.ADMIN_PASSWORD_HASH) {
  made = randomBytes(9).toString('base64url');
  env.ADMIN_PASSWORD = made;
}
env.SESSION_SECRET ||= randomBytes(32).toString('hex');
const config = loadConfig(env, { warn() {} });
console.log('Loading 90 days of demo history...');
const app = await start(config);
console.log(`upcheck demo: http://localhost:${app.port}`);
if (made) console.log(`Log in with the password ${made} (made up for this run only).`);
console.log(`Public status page: http://localhost:${app.port}/status`);
const stop = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
