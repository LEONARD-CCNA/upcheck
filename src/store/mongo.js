// The MongoDB store. Behaves exactly like the memory store (the same contract tests run against both).
//
// Collections:
//   monitors       one document per monitor, with its current state embedded
//   checks         every check; a TTL index deletes them after CHECK_TTL_DAYS
//   rollups        one document per monitor per day, updated with $inc as checks arrive (unique on monitorId+day)
//   incidents      outages, open until the monitor recovers
//   windows        maintenance windows
//   notifications  the alert log; a TTL index keeps 30 days
//   settings       a single document
import { MongoClient, ObjectId } from 'mongodb';
import { DEFAULT_SETTINGS, normaliseRollup } from './memory.js';
import { rollupIncrements } from '../monitor/stats.js';
import { initialState } from '../monitor/state.js';

export const CHECK_TTL_DAYS = 14;

const toId = (id) => {
  try {
    return new ObjectId(String(id));
  } catch {
    return null;
  }
};

function fromDoc(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return { id: String(_id), ...rest };
}

const checkFromDoc = ({ _id, at, ...rest }) => ({ ...rest, at: at instanceof Date ? at.getTime() : at });

export class MongoStore {
  constructor(url, dbName) {
    this.client = new MongoClient(url, { serverSelectionTimeoutMS: 10_000, appName: 'upcheck' });
    this.dbName = dbName;
  }

  async init() {
    await this.client.connect();
    this.db = this.client.db(this.dbName);
    const c = (name) => this.db.collection(name);
    this.c = {
      monitors: c('monitors'),
      checks: c('checks'),
      rollups: c('rollups'),
      incidents: c('incidents'),
      windows: c('windows'),
      notifications: c('notifications'),
      settings: c('settings'),
    };
    await Promise.all([
      this.c.checks.createIndex({ monitorId: 1, at: -1 }),
      this.c.checks.createIndex({ at: 1 }, { expireAfterSeconds: CHECK_TTL_DAYS * 86_400 }),
      this.c.rollups.createIndex({ monitorId: 1, day: 1 }, { unique: true }),
      this.c.incidents.createIndex({ monitorId: 1, startedAt: -1 }),
      this.c.incidents.createIndex({ endedAt: 1 }),
      this.c.notifications.createIndex({ atDate: 1 }, { expireAfterSeconds: 30 * 86_400 }),
    ]);
  }

  async close() {
    await this.client.close();
  }

  // ---- monitors ----

  async listMonitors() {
    const docs = await this.c.monitors.find({}).sort({ name: 1 }).toArray();
    return docs.map(fromDoc);
  }

  async getMonitor(id) {
    const _id = toId(id);
    return _id ? fromDoc(await this.c.monitors.findOne({ _id })) : null;
  }

  async createMonitor(data, now) {
    const doc = { ...data, paused: false, createdAt: now, updatedAt: now, state: initialState() };
    const { insertedId } = await this.c.monitors.insertOne(doc);
    return this.getMonitor(String(insertedId));
  }

  async updateMonitor(id, patch, now) {
    const _id = toId(id);
    if (!_id) return null;
    const { id: _ignored, state: _state, ...fields } = patch;
    const res = await this.c.monitors.findOneAndUpdate({ _id }, { $set: { ...fields, updatedAt: now } }, { returnDocument: 'after' });
    return fromDoc(res);
  }

  async setState(id, state) {
    const _id = toId(id);
    if (_id) await this.c.monitors.updateOne({ _id }, { $set: { state } });
  }

  async deleteMonitor(id) {
    const _id = toId(id);
    if (!_id) return false;
    const { deletedCount } = await this.c.monitors.deleteOne({ _id });
    await Promise.all([
      this.c.checks.deleteMany({ monitorId: id }),
      this.c.rollups.deleteMany({ monitorId: id }),
      this.c.incidents.deleteMany({ monitorId: id }),
      this.c.windows.updateMany({}, { $pull: { monitorIds: id } }),
    ]);
    return deletedCount === 1;
  }

  // ---- checks and roll-ups ----

  async addCheck(check) {
    await this.c.checks.insertOne({ ...check, at: new Date(check.at) });
    const update = { $inc: rollupIncrements(check) };
    if (check.status !== 'down') update.$max = { maxMs: check.ms };
    const filter = { monitorId: check.monitorId, day: check.day };
    try {
      await this.c.rollups.updateOne(filter, update, { upsert: true });
    } catch (err) {
      // Two upserts for a new day can race on the unique index; the second one just needs to run again.
      if (err.code !== 11000) throw err;
      await this.c.rollups.updateOne(filter, update, { upsert: true });
    }
  }

  async recentChecks(monitorId, { since = 0, limit = 500 } = {}) {
    const docs = await this.c.checks.find({ monitorId, at: { $gte: new Date(since) } })
      .sort({ at: -1 }).limit(limit).toArray();
    return docs.map(checkFromDoc);
  }

  async rollups(monitorId, fromDay) {
    const docs = await this.c.rollups.find({ monitorId, day: { $gte: fromDay } }).sort({ day: 1 }).toArray();
    return docs.map(({ _id, ...r }) => normaliseRollup(r));
  }

  async pruneChecks(before) {
    // The TTL index does this on its own schedule; this is here for the same contract as the memory store.
    await this.c.checks.deleteMany({ at: { $lt: new Date(before) } });
  }

  // ---- incidents ----

  async openIncident({ monitorId, startedAt, cause }) {
    const { insertedId } = await this.c.incidents.insertOne({ monitorId, startedAt, endedAt: null, cause });
    return String(insertedId);
  }

  async closeIncident(id, endedAt) {
    const _id = toId(id);
    if (_id) await this.c.incidents.updateOne({ _id, endedAt: null }, { $set: { endedAt } });
  }

  async listIncidents({ monitorId = null, since = 0, limit = 50 } = {}) {
    const filter = { $or: [{ endedAt: null }, { endedAt: { $gte: since } }] };
    if (monitorId !== null) filter.monitorId = monitorId;
    const docs = await this.c.incidents.find(filter).sort({ startedAt: -1 }).limit(limit).toArray();
    return docs.map(fromDoc);
  }

  // ---- maintenance windows ----

  async listWindows() {
    return (await this.c.windows.find({}).toArray()).map(fromDoc);
  }

  async createWindow(w) {
    const { insertedId } = await this.c.windows.insertOne({ ...w });
    return fromDoc(await this.c.windows.findOne({ _id: insertedId }));
  }

  async deleteWindow(id) {
    const _id = toId(id);
    if (!_id) return false;
    return (await this.c.windows.deleteOne({ _id })).deletedCount === 1;
  }

  // ---- settings and the alert log ----

  async getSettings() {
    const doc = await this.c.settings.findOne({ _id: 'settings' });
    if (!doc) return structuredClone(DEFAULT_SETTINGS);
    const { _id, ...s } = doc;
    return { ...structuredClone(DEFAULT_SETTINGS), ...s };
  }

  async saveSettings(s) {
    await this.c.settings.replaceOne({ _id: 'settings' }, { ...s }, { upsert: true });
  }

  async logNotification(n) {
    await this.c.notifications.insertOne({ ...n, atDate: new Date(n.at) });
  }

  async recentNotifications(limit = 20) {
    const docs = await this.c.notifications.find({}).sort({ at: -1 }).limit(limit).toArray();
    return docs.map(({ _id, atDate, ...n }) => n);
  }
}
