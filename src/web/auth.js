// Logging in. There is one admin password (upcheck is for one team), stored as an scrypt hash. Sessions are
// signed cookies, so the server keeps no session table; each form carries a CSRF token derived from the session.
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SESSION_HOURS = 12;

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, 'base64');
  try {
    const got = scryptSync(String(password ?? ''), Buffer.from(salt, 'base64'), expected.length,
      { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
    return timingSafeEqual(got, expected);
  } catch {
    return false;
  }
}

/** Compares two strings in constant time, for API tokens. */
export function sameSecret(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
}

export class Sessions {
  constructor(secret, clock = Date.now) {
    this.secret = secret;
    this.clock = clock;
  }

  sign(data) {
    return createHmac('sha256', this.secret).update(data).digest('base64url');
  }

  /** A new session cookie value; `auth: true` once the password has been given. */
  create(extra = {}) {
    const body = Buffer.from(JSON.stringify({ exp: this.clock() + SESSION_HOURS * 3_600_000, n: randomBytes(16).toString('base64url'), ...extra }))
      .toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  /** The session in a cookie value, or null if it's missing, forged or expired. */
  read(value) {
    if (!value || typeof value !== 'string') return null;
    const [body, sig] = value.split('.');
    if (!body || !sig || !sameSecret(sig, this.sign(body))) return null;
    try {
      const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      return data.exp > this.clock() ? data : null;
    } catch {
      return null;
    }
  }

  csrf(session) {
    return this.sign(`csrf:${session.n}`);
  }

  checkCsrf(session, token) {
    return Boolean(session) && sameSecret(token, this.csrf(session));
  }
}

/** At most `limit` failed logins per address per window; then a wait. Kept in memory. */
export class Throttle {
  constructor({ limit = 10, windowMs = 15 * 60_000, clock = Date.now } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.clock = clock;
    this.failures = new Map();
  }

  retryAfterMs(key) {
    const now = this.clock();
    const list = (this.failures.get(key) || []).filter((t) => t > now - this.windowMs);
    this.failures.set(key, list);
    return list.length >= this.limit ? list[0] + this.windowMs - now : 0;
  }

  fail(key) {
    const list = this.failures.get(key) || [];
    list.push(this.clock());
    this.failures.set(key, list.slice(-this.limit));
    if (this.failures.size > 10_000) this.failures.delete(this.failures.keys().next().value);
  }

  clear(key) {
    this.failures.delete(key);
  }
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
