// Turns what someone typed into the monitor form into a clean monitor, or an error message that says what to fix.
import { splitHostPort, statusAccepted } from '../checks/index.js';

export class InvalidInput extends Error {}

const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS'];
const HOSTNAME = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*\.?$/i;

function int(value, name, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new InvalidInput(`${name} must be a whole number from ${min} to ${max}.`);
  return n;
}

export function validateMonitor(input) {
  const name = String(input.name ?? '').trim();
  if (!name || name.length > 80) throw new InvalidInput('Give the monitor a name (up to 80 characters).');
  const type = String(input.type ?? 'http');
  if (!['http', 'tcp', 'dns'].includes(type)) throw new InvalidInput('Choose HTTP, TCP or DNS.');
  const target = String(input.target ?? '').trim();
  const out = {
    name,
    type,
    target,
    group: String(input.group ?? '').trim().slice(0, 60) || null,
    intervalSec: int(input.intervalSec, 'The interval', 30, 3600, 60),
    timeoutMs: int(input.timeoutMs, 'The timeout', 1000, 30_000, 10_000),
    retries: int(input.retries, 'Failures before alerting', 1, 10, 2),
    remindMin: int(input.remindMin, 'The reminder interval', 0, 1440, 0) || null,
    slowMs: int(input.slowMs, 'The slow limit', 0, 30_000, 0) || null,
    certWarnDays: int(input.certWarnDays, 'Certificate warning days', 1, 90, 14),
    public: input.public === true || input.public === 'on' || input.public === 'true',
  };
  if (out.timeoutMs >= out.intervalSec * 1000) throw new InvalidInput('The timeout must be shorter than the interval.');

  if (type === 'http') {
    let url;
    try {
      url = new URL(target);
    } catch {
      throw new InvalidInput('Give a full web address, like https://example.co.ke/health.');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new InvalidInput('Only http:// and https:// addresses can be checked.');
    if (url.username || url.password) throw new InvalidInput("Don't put a username or password in the address; it would be shown on the dashboard.");
    out.target = url.toString();
    out.method = ['GET', 'HEAD'].includes(String(input.method || 'GET').toUpperCase()) ? String(input.method || 'GET').toUpperCase() : 'GET';
    out.expectStatus = String(input.expectStatus || '200-399').replace(/\s+/g, '');
    if (!/^\d{3}(-\d{3})?(,\d{3}(-\d{3})?)*$/.test(out.expectStatus) || !statusAccepted(Number(out.expectStatus.slice(0, 3)), out.expectStatus)) {
      throw new InvalidInput('Expected status codes look like 200, 200-299 or 200-299,301.');
    }
    out.keyword = String(input.keyword ?? '').slice(0, 200) || null;
    out.followRedirects = input.followRedirects === undefined ? true : input.followRedirects === true || input.followRedirects === 'on';
    out.ignoreTls = input.ignoreTls === true || input.ignoreTls === 'on';
  } else if (type === 'tcp') {
    try {
      const { host } = splitHostPort(target);
      if (!HOSTNAME.test(host) && !/^[\d.]+$/.test(host) && !host.includes(':')) throw new Error('bad host');
    } catch {
      throw new InvalidInput('Give a host and port, like mail.example.co.ke:587.');
    }
  } else {
    if (!HOSTNAME.test(target)) throw new InvalidInput('Give a domain name, like example.co.ke.');
    out.dnsType = DNS_TYPES.includes(String(input.dnsType || 'A').toUpperCase()) ? String(input.dnsType || 'A').toUpperCase() : 'A';
    out.dnsExpect = String(input.dnsExpect ?? '').trim().slice(0, 253) || null;
    out.dnsServer = String(input.dnsServer ?? '').trim() || null;
    if (out.dnsServer && !/^[\d.:a-f]+$/i.test(out.dnsServer)) throw new InvalidInput('The DNS server must be an IP address, like 1.1.1.1.');
  }
  return out;
}

/** Where a monitor points, in a few words, for lists. */
export function describeTarget(m) {
  if (m.type === 'http') return m.target.replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (m.type === 'dns') return `${m.dnsType || 'A'} ${m.target}`;
  return m.target;
}

export { DNS_TYPES };
