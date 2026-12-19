// Runs every monitor on its own interval and turns results into recorded checks, incidents and alerts.
// One process does the checking; run one upcheck per set of monitors, not several behind a load balancer.
import { EventEmitter } from 'node:events';
import { applyResult, checkStatus, STATUS } from './state.js';
import { activeWindow } from './maintenance.js';
import { dayOf } from './stats.js';

/** Runs at most `limit` tasks at once, so 200 monitors due together don't open 200 sockets at once. */
export class Limiter {
  constructor(limit) {
    this.limit = limit;
    this.active = 0;
    this.queue = [];
  }

  run(task) {
    return new Promise((resolve, reject) => {
      const go = () => {
        this.active++;
        Promise.resolve().then(task).then(resolve, reject).finally(() => {
          this.active--;
          const next = this.queue.shift();
          if (next) next();
        });
      };
      if (this.active < this.limit) go();
      else this.queue.push(go);
    });
  }
}

export class Scheduler extends EventEmitter {
  constructor({ store, runCheck, notifier, timeZone, clock = Date.now, concurrency = 8 }) {
    super();
    this.store = store;
    this.runCheck = runCheck;
    this.notifier = notifier;
    this.timeZone = timeZone;
    this.clock = clock;
    this.limiter = new Limiter(concurrency);
    this.timers = new Map();
    this.running = new Set();
    this.stopped = true;
  }

  async start() {
    this.stopped = false;
    for (const m of await this.store.listMonitors()) this.plan(m, true);
    // Raw checks older than two weeks are only kept in roll-ups.
    this.pruneTimer = setInterval(() => this.store.pruneChecks(this.clock() - 14 * 86_400_000).catch(() => {}), 3_600_000);
    this.pruneTimer.unref();
  }

  stop() {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    clearInterval(this.pruneTimer);
  }

  /** Call after a monitor is created, changed, paused or deleted. */
  async refresh(id) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const m = await this.store.getMonitor(id);
    if (m && !this.stopped) this.plan(m, true);
  }

  plan(m, first = false) {
    if (m.paused) return;
    // The first check of each monitor is spread over a few seconds, so a restart doesn't fire everything at once.
    const delay = first ? Math.floor(Math.random() * Math.min(10_000, m.intervalSec * 1000)) : m.intervalSec * 1000;
    const t = setTimeout(() => this.tick(m.id), delay);
    t.unref?.();
    this.timers.set(m.id, t);
  }

  async tick(id) {
    try {
      await this.checkNow(id);
    } catch (err) {
      this.emit('error', err);
    } finally {
      const m = await this.store.getMonitor(id).catch(() => null);
      if (m && !this.stopped) this.plan(m);
    }
  }

  /** Runs one check right away and records it. Returns the monitor's new state, or null if it's gone or paused. */
  async checkNow(id) {
    if (this.running.has(id)) return null; // still busy with the last one
    this.running.add(id);
    try {
      const m = await this.store.getMonitor(id);
      if (!m || m.paused) return null;
      const result = await this.limiter.run(() => this.runCheck(m));
      return await this.record(m, result);
    } finally {
      this.running.delete(id);
    }
  }

  /** Records a result for a monitor: the check, the roll-up, any incident, alerts. Also used by tests and the demo. */
  async record(m, result) {
    const now = this.clock();
    const windows = await this.store.listWindows();
    const inMaintenance = Boolean(activeWindow(windows, m.id, now, this.timeZone));
    const fresh = (await this.store.getMonitor(m.id)) ?? m;
    const { state, events, open, close } = applyResult(fresh, fresh.state, result, now, inMaintenance);

    await this.store.addCheck({
      monitorId: m.id,
      at: now,
      day: dayOf(now, this.timeZone),
      status: checkStatus(fresh, result),
      maintenance: inMaintenance,
      ms: result.ms,
      code: result.code ?? null,
      message: result.message,
    });
    if (close) await this.store.closeIncident(close.id, close.endedAt);
    if (open) state.incidentId = await this.store.openIncident({ monitorId: m.id, ...open });
    await this.store.setState(m.id, state);

    for (const event of events) {
      // Alerts go out in the background, so a slow webhook doesn't delay the next check.
      Promise.resolve(this.notifier?.send(event, fresh)).catch((err) => this.emit('error', err));
    }
    this.emit('check', { monitorId: m.id, state, events, status: state.status });
    return state;
  }

  async pause(id, paused) {
    const m = await this.store.updateMonitor(id, { paused }, this.clock());
    if (!m) return null;
    if (paused) {
      // An outage can't go on while nobody is checking, so pausing ends any open incident.
      if (m.state.incidentId) await this.store.closeIncident(m.state.incidentId, this.clock());
      await this.store.setState(id, { ...m.state, status: STATUS.PAUSED, since: this.clock(), incidentId: null, failures: 0, firstFailureAt: null });
    } else {
      await this.store.setState(id, { ...m.state, status: STATUS.PENDING, since: this.clock(), failures: 0, firstFailureAt: null });
    }
    await this.refresh(id);
    this.emit('check', { monitorId: id, status: paused ? STATUS.PAUSED : STATUS.PENDING });
    return this.store.getMonitor(id);
  }
}
