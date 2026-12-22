// What a check result means for a monitor: its new status, and whether to open or close an incident or send an
// alert. Pure functions with no I/O, so every rule here is tested directly.

export const STATUS = Object.freeze({
  PENDING: 'pending', // no check has finished yet
  UP: 'up',
  DEGRADED: 'degraded', // up, but slower than the monitor's limit
  DOWN: 'down',
  MAINTENANCE: 'maintenance',
  PAUSED: 'paused',
});

export function initialState() {
  return {
    status: STATUS.PENDING,
    since: null,
    lastCheckAt: null,
    lastMs: null,
    lastMessage: null,
    failures: 0,
    firstFailureAt: null,
    incidentId: null,
    alertedAt: null, // when the last down alert or reminder went out
    certDaysLeft: null,
    certWarnedAt: null,
  };
}

/** How a single check is recorded: up, degraded, down, plus whether it ran during maintenance. */
export function checkStatus(monitor, result) {
  if (!result.ok) return STATUS.DOWN;
  return monitor.slowMs && result.ms > monitor.slowMs ? STATUS.DEGRADED : STATUS.UP;
}

/**
 * Applies one check result. Returns { state, events, open, close } where `open` asks for a new incident to be
 * created and `close` for the open one to be closed. Events are what alerts are sent for:
 *   { type: 'down', message }   after `retries` failures in a row (default 2), so one blip doesn't wake anyone
 *   { type: 'still-down', downtimeMs }  every `remindMin` minutes while an outage goes on (off unless set)
 *   { type: 'up', downtimeMs }  on the first success after being down
 *   { type: 'cert', days }      when the TLS certificate is close to expiry, at most once a day
 * During maintenance, checks still run and are recorded, but no incident opens and no down alert is sent.
 */
export function applyResult(monitor, prev, result, now, inMaintenance = false) {
  const p = { ...initialState(), ...prev };
  const state = {
    ...p,
    lastCheckAt: now,
    lastMs: result.ms,
    lastMessage: result.message,
    certDaysLeft: result.certDaysLeft ?? p.certDaysLeft,
  };
  const events = [];
  let open = null;
  let close = null;
  const threshold = Math.max(1, monitor.retries ?? 2);
  const set = (status) => {
    if (state.status !== status) {
      state.status = status;
      state.since = now;
    }
  };

  if (result.ok) {
    state.failures = 0;
    state.firstFailureAt = null;
    if (p.incidentId) {
      close = { id: p.incidentId, endedAt: now };
      events.push({ type: 'up', downtimeMs: p.firstFailureAt ? now - p.firstFailureAt : null, message: result.message });
      state.incidentId = null;
      state.alertedAt = null;
    }
    set(inMaintenance ? STATUS.MAINTENANCE : checkStatus(monitor, result));
  } else {
    state.failures = p.failures + 1;
    state.firstFailureAt = p.firstFailureAt ?? now;
    if (inMaintenance) {
      set(STATUS.MAINTENANCE);
    } else if (state.failures >= threshold) {
      if (!p.incidentId) {
        open = { startedAt: state.firstFailureAt, cause: result.message };
        events.push({ type: 'down', message: result.message, failures: state.failures });
        state.alertedAt = now;
      } else if (monitor.remindMin && now - (p.alertedAt ?? state.firstFailureAt) >= monitor.remindMin * 60_000) {
        events.push({ type: 'still-down', message: result.message, downtimeMs: now - state.firstFailureAt });
        state.alertedAt = now;
      }
      set(STATUS.DOWN);
    } else if (p.status === STATUS.PENDING || p.status === STATUS.MAINTENANCE || p.status === STATUS.PAUSED) {
      // Not confirmed yet and there's no earlier good state to keep showing.
      set(STATUS.PENDING);
    }
    // Otherwise keep showing the previous status until the failure is confirmed.
  }

  const warnDays = monitor.certWarnDays ?? 14;
  if (result.ok && result.certDaysLeft !== null && result.certDaysLeft !== undefined && result.certDaysLeft <= warnDays) {
    if (p.certWarnedAt === null || p.certWarnedAt === undefined || now - p.certWarnedAt >= 86_400_000) {
      events.push({ type: 'cert', days: result.certDaysLeft });
      state.certWarnedAt = now;
    }
  }
  return { state, events, open, close };
}

/** The status page's headline from the public monitors' statuses. */
export function overall(statuses) {
  const live = statuses.filter((s) => s !== STATUS.PAUSED);
  if (live.length === 0) return { level: 'none', text: 'No services are being monitored' };
  const down = live.filter((s) => s === STATUS.DOWN).length;
  if (down > 0 && down === live.length) return { level: 'major', text: 'Major outage' };
  if (down > 0) return { level: 'partial', text: down === 1 ? 'Partial outage: one service is down' : `Partial outage: ${down} services are down` };
  if (live.some((s) => s === STATUS.DEGRADED)) return { level: 'degraded', text: 'Some services are slower than usual' };
  if (live.some((s) => s === STATUS.MAINTENANCE)) return { level: 'maintenance', text: 'Scheduled maintenance in progress' };
  if (live.every((s) => s === STATUS.PENDING)) return { level: 'none', text: 'Waiting for the first checks' };
  return { level: 'ok', text: 'All systems operational' };
}
