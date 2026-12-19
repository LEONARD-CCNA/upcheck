// Maintenance windows: one-off ("Saturday 22:00 to 23:30") or weekly ("every Sunday 02:00 for 60 minutes"),
// for all monitors or a chosen few. Weekly times are in the team's time zone.

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const weekClocks = new Map();

function localParts(ms, timeZone) {
  if (!weekClocks.has(timeZone)) {
    weekClocks.set(timeZone, new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  }
  const parts = weekClocks.get(timeZone).formatToParts(ms);
  const get = (t) => parts.find((p) => p.type === t).value;
  return { weekday: DAYS.indexOf(get('weekday').toLowerCase()), minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

/** Whether `window` covers `monitorId` at `now`. */
export function covers(window, monitorId, now, timeZone) {
  const ids = window.monitorIds || [];
  if (ids.length > 0 && !ids.includes(monitorId)) return false;
  if (window.weekly) {
    const { day, start, minutes } = window.weekly;
    const [h, m] = start.split(':').map(Number);
    const startMin = h * 60 + m;
    const { weekday, minutes: nowMin } = localParts(now, timeZone);
    // Minutes since the start of the week, so a window can run past midnight into the next day.
    const week = 7 * 24 * 60;
    const nowW = weekday * 1440 + nowMin;
    const startW = day * 1440 + startMin;
    const since = (nowW - startW + week) % week;
    return since < minutes;
  }
  return now >= window.startsAt && now < window.endsAt;
}

export function activeWindow(windows, monitorId, now, timeZone) {
  return windows.find((w) => covers(w, monitorId, now, timeZone)) || null;
}

/** Checks a window from the form and returns a clean copy, or throws an Error with a message for the person. */
export function validateWindow(input, monitorIds) {
  const title = String(input.title || '').trim();
  if (!title || title.length > 120) throw new Error('Give the window a title (up to 120 characters).');
  const chosen = [].concat(input.monitorIds || []).filter(Boolean).map(String);
  for (const id of chosen) if (!monitorIds.includes(id)) throw new Error('One of the chosen monitors no longer exists.');
  if (input.kind === 'weekly') {
    const day = DAYS.indexOf(String(input.day || '').toLowerCase());
    if (day < 0) throw new Error('Choose a day of the week.');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.start || '')) throw new Error('Give a start time like 02:00.');
    const minutes = Number(input.minutes);
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 24 * 60) throw new Error('A window lasts 5 minutes to 24 hours.');
    return { title, monitorIds: chosen, weekly: { day, start: input.start, minutes } };
  }
  const startsAt = Number(input.startsAt);
  const endsAt = Number(input.endsAt);
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) throw new Error('Give a start and an end.');
  if (endsAt <= startsAt) throw new Error('The end must be after the start.');
  if (endsAt - startsAt > 7 * 86_400_000) throw new Error('A one-off window can last at most a week.');
  return { title, monitorIds: chosen, startsAt, endsAt };
}

export function describeWindow(w, format) {
  if (w.weekly) {
    const name = DAYS[w.weekly.day][0].toUpperCase() + DAYS[w.weekly.day].slice(1);
    return `Every ${name} at ${w.weekly.start}, for ${w.weekly.minutes} minutes`;
  }
  return `${format(w.startsAt)} to ${format(w.endsAt)}`;
}

export { DAYS };
