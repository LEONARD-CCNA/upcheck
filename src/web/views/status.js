// The public status page: what customers and colleagues see, with no login.
import { html } from '../html.js';
import { page } from './layout.js';
import { uptimeStrip } from './charts.js';
import { formatPct, uptime } from '../../monitor/stats.js';
import { describeWindow } from '../../monitor/maintenance.js';

const LABEL = {
  up: 'Operational', degraded: 'Slower than usual', down: 'Not responding', maintenance: 'Under maintenance',
  pending: 'Checking', paused: 'Not monitored',
};

export function statusPage(ctx, { title, headline, groups, incidents, upcoming, updatedAt }, fmt) {
  const body = html`
    <div class="status">
      <header class="status-head">
        <h1>${title}</h1>
        <p class="banner banner-${headline.level}">${headline.text}</p>
      </header>
      ${upcoming.length ? html`<section class="notice">
        <h2>Planned maintenance</h2>
        <ul>${upcoming.map((w) => html`<li><strong>${w.title}</strong>: ${describeWindow(w, fmt.full).replace(/^Every/, 'every')}</li>`)}</ul>
      </section>` : ''}
      ${groups.map((g) => html`
      <section class="svc-group">
        ${g.name ? html`<h2>${g.name}</h2>` : ''}
        <ul class="services">${g.items.map((s) => html`
          <li class="svc svc-${s.status}">
            <div class="svc-top"><span class="svc-name">${s.name}</span><span class="svc-state"><span class="dot" aria-hidden="true"></span>${LABEL[s.status] ?? s.status}</span></div>
            ${uptimeStrip(s.bars, fmt)}
            <p class="strip-ends"><span>90 days ago</span><span>${formatPct(uptime(s.total))} up</span><span>Today</span></p>
          </li>`)}</ul>
      </section>`)}
      <section class="history">
        <h2>Past incidents</h2>
        ${incidents.length === 0 ? html`<p class="muted">No incidents in the last 14 days.</p>` : html`<ul>${incidents.map((i) => html`
          <li><strong>${i.name} ${i.endedAt === null ? 'is not responding' : 'was not responding'}</strong>
            <span>${fmt.full(i.startedAt)}${i.endedAt === null ? ', ongoing' : `, for ${fmt.duration(i.endedAt - i.startedAt)}`}</span></li>`)}</ul>`}
      </section>
      <footer class="status-foot">Updated at ${fmt.time(updatedAt)} (${fmt.timeZone} time). This page refreshes itself every minute.
        Powered by <a href="https://github.com/LEONARD-CCNA/upcheck">upcheck</a>.</footer>
    </div>`;
  return page({ ...ctx, signedIn: false }, title, body, { head: html`<meta http-equiv="refresh" content="60">` });
}
