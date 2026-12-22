// Alerts by webhook: Slack and Discord incoming webhooks, or any URL that accepts JSON ("generic"). Generic
// webhooks can be signed: the X-Upcheck-Signature header is an HMAC-SHA256 of the body with the shared secret,
// so the receiver can check the alert really came from this upcheck.
import { createHmac } from 'node:crypto';
import { formatDuration } from '../monitor/stats.js';

export const FORMATS = ['slack', 'discord', 'generic'];

/** The one-line text of an alert. */
export function alertText(event, monitor, statusUrl) {
  const where = statusUrl ? ` ${statusUrl}` : '';
  switch (event.type) {
    case 'down':
      return `DOWN: ${monitor.name} isn't responding (${event.message}).${where}`;
    case 'still-down':
      return `STILL DOWN: ${monitor.name} has been down for ${formatDuration(event.downtimeMs)} (${event.message}).${where}`;
    case 'up':
      return `RECOVERED: ${monitor.name} is back up${event.downtimeMs ? ` after ${formatDuration(event.downtimeMs)}` : ''}.${where}`;
    case 'cert':
      return event.days < 0
        ? `CERTIFICATE EXPIRED: ${monitor.name}'s TLS certificate has expired.`
        : `CERTIFICATE: ${monitor.name}'s TLS certificate expires in ${event.days} day${event.days === 1 ? '' : 's'}.`;
    case 'test':
      return `Test alert from upcheck: if you can read this, alerts to this webhook work.`;
    default:
      return `${monitor.name}: ${event.type}`;
  }
}

export function payload(hook, event, monitor, at, statusUrl) {
  const text = alertText(event, monitor, statusUrl);
  if (hook.format === 'slack') return { text };
  if (hook.format === 'discord') return { content: text };
  return {
    event: event.type,
    text,
    at: new Date(at).toISOString(),
    monitor: { id: monitor.id, name: monitor.name, type: monitor.type, target: monitor.target },
    details: { ...event, type: undefined },
  };
}

export function sign(secret, body) {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

/**
 * Sends alerts to every webhook, retrying a failed one (timeouts, 5xx and 429) twice with back-off, and records
 * each attempt's outcome in the store's alert log. Never throws: a broken webhook mustn't stop the checks.
 */
export class Notifier {
  constructor({ store, clock = Date.now, fetchImpl = fetch, statusUrl = null, delays = [1000, 4000] }) {
    this.store = store;
    this.clock = clock;
    this.fetch = fetchImpl;
    this.statusUrl = statusUrl;
    this.delays = delays;
  }

  async send(event, monitor, hooks = null) {
    const list = hooks ?? (await this.store.getSettings()).webhooks ?? [];
    return Promise.all(list.filter((h) => h.enabled !== false).map((h) => this.deliver(h, event, monitor)));
  }

  async deliver(hook, event, monitor) {
    const at = this.clock();
    const body = JSON.stringify(payload(hook, event, monitor, at, this.statusUrl));
    const headers = { 'content-type': 'application/json', 'user-agent': 'upcheck/1.0' };
    if (hook.format === 'generic' && hook.secret) headers['x-upcheck-signature'] = sign(hook.secret, body);
    let outcome = 'failed';
    let detail = '';
    for (let attempt = 0; attempt <= this.delays.length; attempt++) {
      try {
        const res = await this.fetch(hook.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) });
        if (res.ok) {
          outcome = 'sent';
          detail = `HTTP ${res.status}`;
          break;
        }
        detail = `HTTP ${res.status}`;
        if (res.status < 500 && res.status !== 429) break; // a 4xx won't fix itself
      } catch (err) {
        detail = err.name === 'TimeoutError' ? 'Timed out' : err.message;
      }
      if (attempt < this.delays.length) await new Promise((r) => setTimeout(r, this.delays[attempt]));
    }
    const entry = { at, hook: hook.name, event: event.type, monitor: monitor.name, outcome, detail };
    try {
      await this.store.logNotification(entry);
    } catch {
      // The alert log is a convenience; losing an entry is better than crashing the checker.
    }
    return entry;
  }
}
