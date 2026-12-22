// Runs one check against a monitor's target and reports what happened, in the same shape for every type:
// { ok, ms, code, message, certDaysLeft }. A check never throws: every failure becomes ok: false with a reason.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Resolver } from 'node:dns/promises';

const MAX_BODY = 1024 * 1024;
const MAX_REDIRECTS = 5;
const USER_AGENT = 'upcheck/1.0 (+https://github.com/LEONARD-CCNA/upcheck)';

export async function runCheck(monitor) {
  const started = process.hrtime.bigint();
  const elapsed = () => Number((process.hrtime.bigint() - started) / 1_000_000n);
  try {
    switch (monitor.type) {
      case 'http': return await checkHttp(monitor, elapsed);
      case 'tcp': return await checkTcp(monitor, elapsed);
      case 'dns': return await checkDns(monitor, elapsed);
      default: return fail(elapsed(), `Unknown check type "${monitor.type}"`);
    }
  } catch (err) {
    return fail(elapsed(), describeError(err));
  }
}

function fail(ms, message, extra = {}) {
  return { ok: false, ms, code: null, message, certDaysLeft: null, ...extra };
}

/** "200-299,301" style list of accepted status codes. */
export function statusAccepted(code, spec = '200-399') {
  return spec.split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
    const [lo, hi] = part.split('-').map(Number);
    return hi === undefined ? code === lo : code >= lo && code <= hi;
  });
}

export function describeError(err) {
  const known = {
    ENOTFOUND: 'The name does not resolve (DNS lookup failed)',
    EAI_AGAIN: 'DNS lookup timed out',
    ECONNREFUSED: 'Connection refused: nothing is listening on that port',
    ECONNRESET: 'The connection was reset',
    EHOSTUNREACH: 'Host unreachable',
    ENETUNREACH: 'Network unreachable',
    CERT_HAS_EXPIRED: 'The TLS certificate has expired',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'The TLS certificate is self-signed',
    SELF_SIGNED_CERT_IN_CHAIN: 'The TLS certificate chain contains a self-signed certificate',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'The TLS certificate could not be verified',
    ERR_TLS_CERT_ALTNAME_INVALID: 'The TLS certificate is for a different name',
    ETIMEDOUT: 'Timed out',
  };
  return known[err?.code] ?? (err?.message || String(err));
}

function daysLeft(cert) {
  if (!cert || !cert.valid_to) return null;
  const end = Date.parse(cert.valid_to);
  return Number.isFinite(end) ? Math.floor((end - Date.now()) / 86_400_000) : null;
}

async function checkHttp(m, elapsed) {
  let url = new URL(m.target);
  let certDaysLeft = null;
  // One deadline for the whole check, redirects and body included. A socket timeout alone only fires when nothing
  // arrives at all, so a server sending a byte now and then would keep a check, and its monitor, waiting for ever.
  const deadline = AbortSignal.timeout(m.timeoutMs || 10_000);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await request(url, m, deadline);
    if (res.certDaysLeft !== null) certDaysLeft ??= res.certDaysLeft;
    const location = res.headers.location;
    if (m.followRedirects !== false && res.code >= 300 && res.code < 400 && location) {
      url = new URL(location, url);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return fail(elapsed(), `Redirected to an unsupported address (${url.protocol})`, { code: res.code, certDaysLeft });
      }
      continue;
    }
    const ms = elapsed();
    if (!statusAccepted(res.code, m.expectStatus || '200-399')) {
      return fail(ms, `HTTP ${res.code}, expected ${m.expectStatus || '200-399'}`, { code: res.code, certDaysLeft });
    }
    if (m.keyword && !res.body.includes(m.keyword)) {
      return fail(ms, `HTTP ${res.code}, but the page doesn't contain "${m.keyword}"`, { code: res.code, certDaysLeft });
    }
    return { ok: true, ms, code: res.code, message: `HTTP ${res.code}`, certDaysLeft };
  }
  return fail(elapsed(), `More than ${MAX_REDIRECTS} redirects`);
}

function request(url, m, deadline) {
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, fail_) => {
    const reject = (err) => fail_(deadline.aborted ? Object.assign(new Error('Timed out'), { code: 'ETIMEDOUT' }) : err);
    const req = lib.request(url, {
      method: m.method || 'GET',
      signal: deadline,
      headers: { 'user-agent': USER_AGENT, accept: '*/*' },
      rejectUnauthorized: !m.ignoreTls,
      agent: false,
    }, (res) => {
      const cert = res.socket.getPeerCertificate ? res.socket.getPeerCertificate() : null;
      const chunks = [];
      let size = 0;
      const finish = () => resolve({
        code: res.statusCode,
        headers: res.headers,
        body: m.keyword ? Buffer.concat(chunks).toString('utf8') : '',
        certDaysLeft: url.protocol === 'https:' ? daysLeft(cert) : null,
      });
      res.on('data', (c) => {
        chunks.push(c);
        size += c.length;
        if (size >= MAX_BODY) { // enough to judge the page by; don't download the rest of a video
          finish();
          req.destroy();
        }
      });
      res.on('end', finish);
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

/** "host:port", with [::1]:443 style for IPv6. */
export function splitHostPort(target) {
  const m = /^\[([^\]]+)\]:(\d+)$/.exec(target) || /^([^:]+):(\d+)$/.exec(target);
  if (!m) throw new Error('Use host:port, like mail.example.co.ke:587');
  const port = Number(m[2]);
  if (port < 1 || port > 65535) throw new Error('The port must be between 1 and 65535');
  return { host: m[1], port };
}

function checkTcp(m, elapsed) {
  const { host, port } = splitHostPort(m.target);
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(m.timeoutMs || 10_000);
    socket.once('connect', () => done({ ok: true, ms: elapsed(), code: null, message: `Port ${port} is open`, certDaysLeft: null }));
    socket.once('timeout', () => done(fail(elapsed(), `No answer on port ${port} in time`)));
    socket.once('error', (err) => done(fail(elapsed(), describeError(err))));
  });
}

async function checkDns(m, elapsed) {
  const resolver = new Resolver({ timeout: m.timeoutMs || 5_000, tries: 1 });
  if (m.dnsServer) resolver.setServers([m.dnsServer]);
  const type = m.dnsType || 'A';
  const records = await resolver.resolve(m.target, type);
  const flat = records.map((r) => (typeof r === 'string' ? r : Array.isArray(r) ? r.join('') : r.exchange || r.value || JSON.stringify(r)));
  const ms = elapsed();
  if (flat.length === 0) return fail(ms, `No ${type} records`);
  if (m.dnsExpect && !flat.some((r) => r.toLowerCase() === m.dnsExpect.toLowerCase())) {
    return fail(ms, `${type} is ${flat.join(', ')}, expected ${m.dnsExpect}`);
  }
  return { ok: true, ms, code: null, message: `${type} ${flat.slice(0, 3).join(', ')}${flat.length > 3 ? '…' : ''}`, certDaysLeft: null };
}
