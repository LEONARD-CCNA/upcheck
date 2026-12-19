// Charts drawn as SVG on the server: no chart library, no JavaScript needed to see them.
import { html, raw } from '../html.js';
import { formatPct } from '../../monitor/stats.js';

const r1 = (n) => Math.round(n * 10) / 10;

/** A "nice" axis maximum: 100, 200, 250, 500, 1000, ... */
export function niceMax(v) {
  if (v <= 0) return 100;
  const mag = 10 ** Math.floor(Math.log10(v));
  for (const step of [1, 2, 2.5, 5, 10]) if (v <= step * mag) return step * mag;
  return 10 * mag;
}

/** A small line of the last checks' response times; failed checks are red ticks along the bottom. */
export function sparkline(checks, { width = 120, height = 28 } = {}) {
  const pts = [...checks].sort((a, b) => a.at - b.at);
  if (pts.length < 2) return html`<span class="spark-empty">Not enough checks yet</span>`;
  const max = niceMax(Math.max(...pts.filter((c) => c.status !== 'down').map((c) => c.ms), 1));
  const x = (i) => r1((i / (pts.length - 1)) * width);
  const y = (ms) => r1(height - 3 - (Math.min(ms, max) / max) * (height - 6));
  let d = '';
  let pen = false;
  const ticks = [];
  pts.forEach((c, i) => {
    if (c.status === 'down') {
      ticks.push(`<rect x="${x(i) - 1}" y="${height - 4}" width="2" height="4" class="spark-down"/>`);
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${x(i)} ${y(c.ms)}`;
    pen = true;
  });
  return raw(`<svg class="spark" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">`
    + `<path d="${d}" class="spark-line"/>${ticks.join('')}</svg>`);
}

/**
 * Response time over a period, with a time axis in the team's zone. Gaps are where checks failed, drawn as red
 * bands so an outage is visible at a glance.
 */
export function responseChart(checks, { from, to, fmt, width = 760, height = 200 } = {}) {
  const pts = [...checks].sort((a, b) => a.at - b.at);
  const left = 48;
  const bottom = 24;
  const w = width - left - 8;
  const h = height - bottom - 8;
  const answered = pts.filter((c) => c.status !== 'down');
  const max = niceMax(Math.max(...answered.map((c) => c.ms), 1));
  const x = (t) => r1(left + ((t - from) / (to - from)) * w);
  const y = (ms) => r1(8 + h - (Math.min(ms, max) / max) * h);
  const parts = [];
  for (const frac of [0, 0.5, 1]) {
    const v = max * frac;
    parts.push(`<line x1="${left}" x2="${left + w}" y1="${y(v)}" y2="${y(v)}" class="grid"/>`);
    parts.push(`<text x="${left - 6}" y="${y(v) + 4}" class="axis" text-anchor="end">${v >= 1000 ? `${v / 1000} s` : `${v} ms`}</text>`);
  }
  const hours = (to - from) / 3_600_000;
  const stepH = hours <= 6 ? 1 : hours <= 24 ? 6 : 24;
  const firstTick = Math.ceil(from / (stepH * 3_600_000)) * stepH * 3_600_000;
  for (let t = firstTick; t <= to; t += stepH * 3_600_000) {
    parts.push(`<text x="${x(t)}" y="${height - 6}" class="axis" text-anchor="middle">${fmt.time(t)}</text>`);
  }
  // Red bands for runs of failed checks.
  let runStart = null;
  pts.forEach((c, i) => {
    if (c.status === 'down' && runStart === null) runStart = c.at;
    const next = pts[i + 1];
    if (runStart !== null && (!next || next.status !== 'down')) {
      const end = next ? next.at : c.at + 60_000;
      parts.push(`<rect x="${x(runStart)}" y="8" width="${Math.max(2, r1(x(end) - x(runStart)))}" height="${h}" class="band-down"/>`);
      runStart = null;
    }
  });
  let d = '';
  let area = '';
  let seg = [];
  const flush = () => {
    if (seg.length > 1) {
      d += seg.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join('');
      area += `M${seg[0][0]} ${8 + h}${seg.map((p) => `L${p[0]} ${p[1]}`).join('')}L${seg.at(-1)[0]} ${8 + h}Z`;
    }
    seg = [];
  };
  for (const c of pts) {
    if (c.status === 'down') flush();
    else seg.push([x(c.at), y(c.ms)]);
  }
  flush();
  parts.push(`<path d="${area}" class="area"/><path d="${d}" class="line"/>`);
  const label = answered.length ? `Response times from ${fmt.when(from)} to ${fmt.when(to)}` : 'No answered checks in this period';
  return raw(`<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${label}">${parts.join('')}</svg>`);
}

/** The 90-day strip: one bar per day, coloured by that day's uptime, with the figure in its tooltip. */
export function uptimeStrip(bars, fmt) {
  const n = bars.length;
  const gap = 2;
  const bw = 6;
  const width = n * (bw + gap) - gap;
  const rects = bars.map((b, i) => {
    const label = b.level === 'none' ? `${fmt.day(b.day)}: no data`
      : b.level === 'maintenance' ? `${fmt.day(b.day)}: maintenance`
        : `${fmt.day(b.day)}: ${formatPct(b.uptime)} up${b.down ? `, ${b.down} failed check${b.down === 1 ? '' : 's'}` : ''}`;
    return `<rect x="${i * (bw + gap)}" y="0" width="${bw}" height="28" rx="1.5" class="day day-${b.level}"><title>${label}</title></rect>`;
  });
  return html`<svg class="strip" viewBox="0 0 ${width} 28" preserveAspectRatio="none" role="img"
    aria-label="Uptime for each of the last ${n} days">${raw(rects.join(''))}</svg>`;
}
