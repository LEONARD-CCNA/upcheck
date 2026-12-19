// Times and numbers as people read them, in the team's time zone.
import { formatDuration } from '../../monitor/stats.js';

export function makeFormat(timeZone, now) {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const dayMonth = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short' });
  const full = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const dateOnly = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });

  const f = {
    now,
    timeZone,
    time: (ms) => time.format(ms),
    /** "14:05" today, "17 Dec 14:05" otherwise. */
    when(ms) {
      if (ms === null || ms === undefined) return 'Never';
      return dateOnly.format(ms) === dateOnly.format(now) ? `Today ${time.format(ms)}` : `${dayMonth.format(ms)} ${time.format(ms)}`;
    },
    full: (ms) => full.format(ms),
    day: (isoDay) => dayMonth.format(Date.parse(`${isoDay}T12:00:00Z`)),
    iso: (ms) => new Date(ms).toISOString(),
    ago(ms) {
      if (ms === null || ms === undefined) return 'never';
      const s = Math.max(0, Math.round((now - ms) / 1000));
      if (s < 10) return 'just now';
      if (s < 60) return `${s} s ago`;
      if (s < 3600) return `${Math.floor(s / 60)} min ago`;
      if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
      return `${Math.floor(s / 86_400)} days ago`;
    },
    ms: (v) => (v === null || v === undefined ? '–' : v >= 10_000 ? `${(v / 1000).toFixed(1)} s` : `${v} ms`),
    duration: formatDuration,
    /** A datetime-local value ("2026-12-20T22:00") in the team's zone. */
    localInput(ms) {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(ms).map((x) => [x.type, x.value]));
      return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
    },
  };
  return f;
}

/** The moment a datetime-local value ("2026-12-20T22:00") means in a time zone. */
export function zonedToEpoch(value, timeZone) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || ''));
  if (!m) return NaN;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  // Guess the offset, then correct it once (enough for zones with daylight saving, too).
  let t = wall;
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(t).map((x) => [x.type, x.value]));
    const seen = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    t += wall - seen;
  }
  return t;
}
