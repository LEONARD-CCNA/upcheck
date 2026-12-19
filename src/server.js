// Starts upcheck: storage, the checker and the web app.
import http from 'node:http';
import { loadConfig } from './config.js';
import { MemoryStore } from './store/memory.js';
import { Scheduler } from './monitor/scheduler.js';
import { runCheck } from './checks/index.js';
import { Notifier } from './notify/webhook.js';
import { createApp } from './web/app.js';

export async function start(config, { store: givenStore = null, clock = Date.now, checker = runCheck } = {}) {
  let store = givenStore;
  if (!store) {
    if (config.mongoUrl) {
      const { MongoStore } = await import('./store/mongo.js');
      store = new MongoStore(config.mongoUrl, config.mongoDb);
    } else {
      store = new MemoryStore();
    }
    await store.init();
  }
  if (config.demo) {
    // The demo's sites are made up, so its checks are simulated rather than sent anywhere.
    const { loadDemo, demoChecker } = await import('../tools/demo-data.js');
    if ((await store.listMonitors()).length === 0) await loadDemo(store, { now: clock(), timeZone: config.timeZone });
    checker = demoChecker(clock(), config.timeZone);
  }
  const notifier = new Notifier({ store, clock, statusUrl: config.publicUrl ? `${config.publicUrl}/status` : null });
  const scheduler = new Scheduler({ store, runCheck: checker, notifier, timeZone: config.timeZone, clock, concurrency: config.concurrency });
  scheduler.on('error', (err) => console.error('upcheck: check failed', err));
  const server = http.createServer(createApp({ store, scheduler, config, clock }));
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  await new Promise((resolve) => server.listen(config.port, config.host, resolve));
  if (!config.noChecks) await scheduler.start();
  return {
    server,
    store,
    scheduler,
    port: server.address().port,
    async close() {
      scheduler.stop();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await store.close();
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const config = loadConfig();
    const app = await start(config);
    console.log(`upcheck is running on port ${app.port} (time zone ${config.timeZone}, ${config.mongoUrl ? 'MongoDB' : 'in-memory'} storage)`);
    const stop = async () => {
      await app.close();
      process.exit(0);
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  } catch (err) {
    console.error(`upcheck: ${err.message}`);
    process.exit(1);
  }
}
