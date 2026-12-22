// The admin pages: monitors, one monitor, the monitor form, maintenance, alerts and settings, login.
import { html } from '../html.js';
import { csrfField, mark, page, pill } from './layout.js';
import { responseChart, sparkline, uptimeStrip } from './charts.js';
import { averageMs, formatPct, percentile, uptime } from '../../monitor/stats.js';
import { describeTarget, DNS_TYPES } from '../../monitor/validate.js';
import { DAYS, describeWindow } from '../../monitor/maintenance.js';
import { FORMATS } from '../../notify/webhook.js';

const REMIND = [[0, 'Never'], [30, 'Every 30 minutes'], [60, 'Every hour'], [240, 'Every 4 hours'], [1440, 'Once a day']];
const TYPE_LABEL = { http: 'HTTP', tcp: 'TCP port', dns: 'DNS' };

function certCell(m) {
  const d = m.state?.certDaysLeft;
  if (m.type !== 'http' || !m.target.startsWith('https:') || d === null || d === undefined) return html`<span class="muted">–</span>`;
  const warn = d <= (m.certWarnDays ?? 14);
  return html`<span class="${warn ? 'cert-warn' : ''}">${d < 0 ? 'Expired' : `${d} days`}</span>`;
}

// ---- monitors list ----

export function dashboard(ctx, rows, fmt) {
  const counts = rows.reduce((acc, r) => ({ ...acc, [r.m.state.status]: (acc[r.m.state.status] || 0) + 1 }), {});
  const summary = rows.length === 0 ? 'No monitors yet'
    : [['down', 'down'], ['degraded', 'slow'], ['up', 'up'], ['maintenance', 'in maintenance'], ['paused', 'paused'], ['pending', 'waiting']]
      .filter(([k]) => counts[k]).map(([k, label]) => `${counts[k]} ${label}`).join(', ');
  const body = rows.length === 0 ? html`
    <div class="empty">
      <h2>Add your first monitor</h2>
      <p>A monitor checks a website, a port or a DNS record every minute and tells you when it stops answering.</p>
      <p><a class="btn btn-primary" href="/monitors/new">Add a monitor</a></p>
    </div>` : html`
    <div class="table-wrap"><table class="monitors">
      <thead><tr><th scope="col">Status</th><th scope="col">Monitor</th><th scope="col">Last hour</th>
      <th scope="col" class="num">Response</th><th scope="col" class="num">24 hours</th><th scope="col" class="num">30 days</th>
      <th scope="col" class="num">Certificate</th><th scope="col">Checked</th></tr></thead>
      <tbody>${rows.map((r) => html`
        <tr data-monitor="${r.m.id}" class="row-${r.m.state.status}">
          <td class="status-cell">${pill(r.m.state.status)}</td>
          <td class="name-cell"><a href="/monitors/${r.m.id}">${r.m.name}</a><span class="target"><span class="kind">${TYPE_LABEL[r.m.type]}</span>${describeTarget(r.m)}</span></td>
          <td>${sparkline(r.recent)}</td>
          <td class="num">${fmt.ms(r.m.state.lastMs)}</td>
          <td class="num">${formatPct(uptime(r.day))}</td>
          <td class="num">${formatPct(uptime(r.month))}</td>
          <td class="num">${certCell(r.m)}</td>
          <td class="checked" data-checked="${r.m.state.lastCheckAt ?? ''}">${fmt.ago(r.m.state.lastCheckAt)}</td>
        </tr>`)}</tbody>
    </table></div>`;
  return page(ctx, 'Monitors', html`
    <div class="head">
      <div><h1>Monitors</h1><p class="sub" id="summary">${summary}</p></div>
      <a class="btn btn-primary" href="/monitors/new">Add a monitor</a>
    </div>
    ${body}`);
}

// ---- one monitor ----

export function monitorPage(ctx, d, fmt) {
  const { m } = d;
  const tile = (label, value, note = '') => html`<div class="tile"><span class="tile-v">${value}</span><span class="tile-l">${label}</span>${note ? html`<span class="tile-n">${note}</span>` : ''}</div>`;
  const p95 = percentile(d.month);
  return page(ctx, m.name, html`
    <p class="crumbs"><a href="/">Monitors</a></p>
    <div class="head">
      <div>
        <h1>${m.name}</h1>
        <p class="sub">${pill(m.state.status)} <span>${m.state.since ? `since ${fmt.when(m.state.since)}` : ''}</span>
          <span class="target-inline"><span class="kind">${TYPE_LABEL[m.type]}</span>${m.type === 'http' ? html`<a href="${m.target}" rel="noopener noreferrer">${describeTarget(m)}</a>` : describeTarget(m)}</span></p>
        ${m.state.lastMessage ? html`<p class="last">Last check ${fmt.ago(m.state.lastCheckAt)}: ${m.state.lastMessage}</p>` : ''}
      </div>
      <div class="actions">
        <form method="post" action="/monitors/${m.id}/check">${csrfField(ctx)}<button class="btn" type="submit"${m.paused ? ' disabled' : ''}>Check now</button></form>
        <form method="post" action="/monitors/${m.id}/${m.paused ? 'resume' : 'pause'}">${csrfField(ctx)}<button class="btn" type="submit">${m.paused ? 'Resume' : 'Pause'}</button></form>
        <a class="btn" href="/monitors/${m.id}/edit">Edit</a>
      </div>
    </div>
    <div class="tiles">
      ${tile('Up, last 24 hours', formatPct(uptime(d.day)))}
      ${tile('Up, last 7 days', formatPct(uptime(d.week)))}
      ${tile('Up, last 30 days', formatPct(uptime(d.month)))}
      ${tile('Average response, 24 hours', fmt.ms(averageMs(d.day)))}
      ${tile('95% of answers came within this, 30 days', p95 === undefined ? '–' : p95 === null ? 'over 10 s' : fmt.ms(p95))}
      ${m.type === 'http' && m.target.startsWith('https:') ? tile('Certificate expires in', certCell(m)) : ''}
    </div>
    <section class="panel">
      <h2>Response time, last 24 hours</h2>
      ${responseChart(d.recent, { from: fmt.now - 86_400_000, to: fmt.now, fmt })}
    </section>
    <section class="panel">
      <h2>Last 90 days</h2>
      ${uptimeStrip(d.bars, fmt)}
      <p class="strip-ends"><span>${fmt.day(d.bars[0].day)}</span><span>Today</span></p>
    </section>
    <div class="two">
      <section class="panel">
        <h2>Incidents</h2>
        ${d.incidents.length === 0 ? html`<p class="muted">No outages recorded.</p>` : html`<ul class="incidents">${d.incidents.map((i) => html`
          <li class="${i.endedAt === null ? 'ongoing' : ''}"><strong>${i.endedAt === null ? 'Ongoing' : fmt.duration(i.endedAt - i.startedAt)}</strong>
          <span>${fmt.when(i.startedAt)}${i.endedAt ? ` to ${fmt.time(i.endedAt)}` : ''}</span><span class="muted">${i.cause}</span></li>`)}</ul>`}
      </section>
      <section class="panel">
        <h2>Latest checks</h2>
        <table class="checks"><tbody>${d.recent.slice(0, 12).map((c) => html`
          <tr><td>${fmt.time(c.at)}</td><td>${pill(c.maintenance ? 'maintenance' : c.status)}</td><td class="num">${c.status === 'down' ? '' : fmt.ms(c.ms)}</td><td class="msg">${c.message}</td></tr>`)}</tbody></table>
      </section>
    </div>
    <details class="danger">
      <summary>Delete this monitor</summary>
      <form method="post" action="/monitors/${m.id}/delete">${csrfField(ctx)}
        <p>Deleting removes ${m.name} and all its history. This can't be undone; pausing keeps the history.</p>
        <button class="btn btn-danger" type="submit">Delete ${m.name}</button>
      </form>
    </details>`);
}

// ---- the monitor form ----

export function monitorForm(ctx, { m = null, values = {}, error = null }) {
  const v = { type: 'http', intervalSec: 60, timeoutMs: 10000, retries: 2, expectStatus: '200-399', method: 'GET', certWarnDays: 14, dnsType: 'A', public: m ? m.public : true, followRedirects: true, ...m, ...values };
  const checked = (b) => (b === true || b === 'on' || b === 'true' ? html` checked` : '');
  const sel = (a, b) => (String(a) === String(b) ? html` selected` : '');
  const action = m ? `/monitors/${m.id}/edit` : '/monitors/new';
  return page(ctx, m ? `Edit ${m.name}` : 'Add a monitor', html`
    <p class="crumbs"><a href="/">Monitors</a>${m ? html` / <a href="/monitors/${m.id}">${m.name}</a>` : ''}</p>
    <h1>${m ? `Edit ${m.name}` : 'Add a monitor'}</h1>
    ${error ? html`<p class="flash flash-error" role="alert">${error}</p>` : ''}
    <form method="post" action="${action}" class="form" id="monitor-form">
      ${csrfField(ctx)}
      <label class="field"><span>Name</span><input name="name" value="${v.name ?? ''}" maxlength="80" required placeholder="Online shop"></label>
      <fieldset class="field">
        <legend>What to check</legend>
        <div class="choices">
          ${[['http', 'A website or API', 'Fetches the address and checks the answer'], ['tcp', 'A port', 'Checks something answers, like a mail or database server'], ['dns', 'A DNS record', 'Checks a name resolves, optionally to a given value']].map(([val, label, hint]) => html`
          <label class="choice"><input type="radio" name="type" value="${val}"${checked(v.type === val)}><span><strong>${label}</strong>${hint}</span></label>`)}
        </div>
      </fieldset>
      <label class="field"><span>Address</span><input name="target" value="${v.target ?? ''}" required placeholder="https://shop.example.co.ke  or  mail.example.co.ke:587  or  example.co.ke">
        <small>A full web address, a host and port, or a domain name, to match what you're checking.</small></label>

      <fieldset class="group" data-for="http"><legend>Website options</legend>
        <div class="row">
          <label class="field"><span>Accepted status codes</span><input name="expectStatus" value="${v.expectStatus}"><small>Like 200-399 or 200,301</small></label>
          <label class="field"><span>Method</span><select name="method"><option${sel(v.method, 'GET')}>GET</option><option${sel(v.method, 'HEAD')}>HEAD</option></select></label>
        </div>
        <label class="field"><span>Text the page must contain</span><input name="keyword" value="${v.keyword ?? ''}" maxlength="200" placeholder="Add to cart"><small>Optional. Catches a page that answers 200 but shows an error.</small></label>
        <label class="check"><input type="checkbox" name="followRedirects"${checked(v.followRedirects)}> Follow redirects</label>
        <label class="check"><input type="checkbox" name="ignoreTls"${checked(v.ignoreTls)}> Accept invalid TLS certificates <small>(only for internal test servers)</small></label>
        <label class="field narrow-field"><span>Warn when the certificate expires within</span><input name="certWarnDays" type="number" min="1" max="90" value="${v.certWarnDays}"><small>days</small></label>
      </fieldset>
      <fieldset class="group" data-for="dns"><legend>DNS options</legend>
        <div class="row">
          <label class="field"><span>Record type</span><select name="dnsType">${DNS_TYPES.map((t) => html`<option${sel(v.dnsType, t)}>${t}</option>`)}</select></label>
          <label class="field"><span>Expected value</span><input name="dnsExpect" value="${v.dnsExpect ?? ''}" placeholder="196.201.214.10"><small>Optional</small></label>
          <label class="field"><span>Ask this DNS server</span><input name="dnsServer" value="${v.dnsServer ?? ''}" placeholder="1.1.1.1"><small>Optional</small></label>
        </div>
      </fieldset>

      <fieldset class="group"><legend>Timing and alerts</legend>
        <div class="row">
          <label class="field"><span>Check every</span><select name="intervalSec">${[[30, '30 seconds'], [60, 'minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes'], [1800, '30 minutes'], [3600, 'hour']].map(([s, l]) => html`<option value="${s}"${sel(v.intervalSec, s)}>${l}</option>`)}</select></label>
          <label class="field"><span>Give up after</span><select name="timeoutMs">${[[2000, '2 seconds'], [5000, '5 seconds'], [10000, '10 seconds'], [20000, '20 seconds']].map(([s, l]) => html`<option value="${s}"${sel(v.timeoutMs, s)}>${l}</option>`)}</select></label>
          <label class="field"><span>Alert after</span><select name="retries">${[1, 2, 3, 5].map((n) => html`<option value="${n}"${sel(v.retries, n)}>${n === 1 ? '1 failed check' : `${n} failed checks in a row`}</option>`)}</select></label>
          <label class="field"><span>Remind while it's down</span><select name="remindMin">${REMIND.map(([n, text]) => html`<option value="${n}"${sel(v.remindMin ?? 0, n)}>${text}</option>`)}</select></label>
          <label class="field"><span>Call it slow above</span><input name="slowMs" type="number" min="0" max="30000" step="50" value="${v.slowMs ?? ''}" placeholder="No limit"><small>milliseconds</small></label>
        </div>
        <label class="field"><span>Group</span><input name="group" value="${v.group ?? ''}" maxlength="60" placeholder="Website"><small>Monitors with the same group are listed together on the status page.</small></label>
        <label class="check"><input type="checkbox" name="public"${checked(v.public)}> Show on the public status page</label>
      </fieldset>
      <div class="form-foot"><button class="btn btn-primary" type="submit">${m ? 'Save changes' : 'Add monitor'}</button> <a href="${m ? `/monitors/${m.id}` : '/'}">Cancel</a></div>
    </form>`);
}

// ---- maintenance ----

export function maintenancePage(ctx, { windows, monitors, active, error, values = {} }, fmt) {
  const names = new Map(monitors.map((m) => [m.id, m.name]));
  const defaultStart = values.startsAt || fmt.localInput(fmt.now + 3_600_000);
  const defaultEnd = values.endsAt || fmt.localInput(fmt.now + 2 * 3_600_000);
  return page(ctx, 'Maintenance', html`
    <h1>Maintenance windows</h1>
    <p class="sub">During a window, checks still run and are recorded, but nothing alerts and the status page says maintenance is planned. Times are ${fmt.timeZone} time.</p>
    ${error ? html`<p class="flash flash-error" role="alert">${error}</p>` : ''}
    <section class="panel">
      ${windows.length === 0 ? html`<p class="muted">No windows planned.</p>` : html`<ul class="windows">${windows.map((w) => html`
        <li>
          <div><strong>${w.title}</strong>${active.has(w.id) ? html` <span class="pill pill-maintenance"><span class="dot"></span>Now</span>` : ''}
            <span>${describeWindow(w, fmt.full)}</span>
            <span class="muted">${(w.monitorIds || []).length === 0 ? 'All monitors' : w.monitorIds.map((id) => names.get(id) || 'Deleted').join(', ')}</span></div>
          <form method="post" action="/maintenance/${w.id}/delete">${csrfField(ctx)}<button class="btn btn-small" type="submit">Remove</button></form>
        </li>`)}</ul>`}
    </section>
    <section class="panel">
      <h2>Plan a window</h2>
      <form method="post" action="/maintenance" class="form">
        ${csrfField(ctx)}
        <label class="field"><span>What's happening</span><input name="title" maxlength="120" required value="${values.title ?? ''}" placeholder="Router firmware upgrade"></label>
        <fieldset class="field"><legend>When</legend>
          <label class="check"><input type="radio" name="kind" value="once"${values.kind !== 'weekly' ? html` checked` : ''}> Once</label>
          <div class="row">
            <label class="field"><span>From</span><input type="datetime-local" name="startsAt" value="${defaultStart}"></label>
            <label class="field"><span>To</span><input type="datetime-local" name="endsAt" value="${defaultEnd}"></label>
          </div>
          <label class="check"><input type="radio" name="kind" value="weekly"${values.kind === 'weekly' ? html` checked` : ''}> Every week</label>
          <div class="row">
            <label class="field"><span>On</span><select name="day">${DAYS.map((d) => html`<option value="${d}"${values.day === d ? html` selected` : ''}>${d[0].toUpperCase() + d.slice(1)}</option>`)}</select></label>
            <label class="field"><span>At</span><input name="start" value="${values.start ?? '02:00'}" pattern="[0-2][0-9]:[0-5][0-9]"></label>
            <label class="field"><span>For</span><input name="minutes" type="number" min="5" max="1440" value="${values.minutes ?? 60}"><small>minutes</small></label>
          </div>
        </fieldset>
        <fieldset class="field"><legend>Which monitors</legend>
          <p class="hint">Choose none for all of them.</p>
          <div class="checklist">${monitors.map((m) => html`<label class="check"><input type="checkbox" name="monitorIds" value="${m.id}"> ${m.name}</label>`)}</div>
        </fieldset>
        <button class="btn btn-primary" type="submit">Plan window</button>
      </form>
    </section>`, { head: '' });
}

// ---- alerts and settings ----

export function settingsPage(ctx, { settings, log, error, apiEnabled }, fmt) {
  return page(ctx, 'Alerts and settings', html`
    <h1>Alerts and settings</h1>
    ${error ? html`<p class="flash flash-error" role="alert">${error}</p>` : ''}
    <section class="panel">
      <h2>Where alerts go</h2>
      <p class="sub">Alerts are sent when a monitor goes down (after its failed checks in a row), when it recovers, and when a certificate is about to expire.</p>
      ${settings.webhooks.length === 0 ? html`<p class="muted">No webhooks yet, so alerts only show here.</p>` : html`<ul class="hooks">${settings.webhooks.map((h) => html`
        <li><div><strong>${h.name}</strong><span class="muted">${h.format === 'generic' ? `JSON${h.secret ? ', signed' : ''}` : h.format[0].toUpperCase() + h.format.slice(1)}, to ${new URL(h.url).host}</span></div>
          <div class="actions">
            <form method="post" action="/settings/webhooks/${h.id}/test">${csrfField(ctx)}<button class="btn btn-small" type="submit">Send a test</button></form>
            <form method="post" action="/settings/webhooks/${h.id}/delete">${csrfField(ctx)}<button class="btn btn-small" type="submit">Remove</button></form>
          </div></li>`)}</ul>`}
      <form method="post" action="/settings/webhooks" class="form">
        ${csrfField(ctx)}
        <div class="row">
          <label class="field"><span>Name</span><input name="name" required maxlength="60" placeholder="IT team on Slack"></label>
          <label class="field"><span>Kind</span><select name="format">${FORMATS.map((f) => html`<option value="${f}">${f === 'generic' ? 'Any JSON webhook' : f[0].toUpperCase() + f.slice(1)}</option>`)}</select></label>
        </div>
        <label class="field"><span>Webhook address</span><input name="url" type="url" required placeholder="https://hooks.slack.com/services/..."></label>
        <label class="field"><span>Signing secret</span><input name="secret" maxlength="200" autocomplete="off"><small>Optional, for "Any JSON webhook": requests get an X-Upcheck-Signature header with an HMAC-SHA256 of the body.</small></label>
        <button class="btn btn-primary" type="submit">Add webhook</button>
      </form>
    </section>
    <section class="panel">
      <h2>Recent alerts</h2>
      ${log.length === 0 ? html`<p class="muted">None sent yet.</p>` : html`<table class="checks"><tbody>${log.map((n) => html`
        <tr><td>${fmt.when(n.at)}</td><td>${n.monitor}</td><td>${n.event}</td><td>${n.hook}</td><td class="${n.outcome === 'sent' ? '' : 'bad'}">${n.outcome === 'sent' ? 'Sent' : 'Failed'}: ${n.detail}</td></tr>`)}</tbody></table>`}
    </section>
    <section class="panel">
      <h2>Status page</h2>
      <form method="post" action="/settings" class="form">
        ${csrfField(ctx)}
        <label class="field"><span>Title</span><input name="title" maxlength="80" value="${settings.title}"></label>
        <button class="btn" type="submit">Save</button>
      </form>
      <p class="hint">The public page is at <a href="/status">/status</a>, and as JSON at <a href="/api/status">/api/status</a>.
      ${apiEnabled ? 'The monitor API is on (API_TOKEN is set).' : 'Set API_TOKEN to turn on the monitor API.'}</p>
    </section>`);
}

// ---- login and errors ----

export function loginPage(ctx, { error = null, next = '' }) {
  return page(ctx, 'Log in', html`
    <div class="login">
      <p class="login-brand">${mark()}<span>upcheck</span></p>
      <h1>Log in</h1>
      ${error ? html`<p class="flash flash-error" role="alert">${error}</p>` : ''}
      <form method="post" action="/login" class="form">
        ${csrfField(ctx)}
        <input type="hidden" name="next" value="${next}">
        <label class="field"><span>Password</span><input type="password" name="password" autocomplete="current-password" required autofocus></label>
        <button class="btn btn-primary" type="submit">Log in</button>
      </form>
      <p class="hint"><a href="/status">See the public status page</a></p>
    </div>`);
}

export function errorPage(ctx, status, heading, message) {
  return page(ctx, heading, html`<div class="errorpage"><p class="code">${status}</p><h1>${heading}</h1><p>${message}</p><p><a href="/">Back to the monitors</a></p></div>`);
}
