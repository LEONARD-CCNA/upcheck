import { randomBytes } from 'node:crypto';
import { MemoryStore } from '../src/store/memory.js';
import { storeContract } from './store-contract.js';

storeContract('memory', async () => new MemoryStore());

// In CI, MONGO_URL points at a real MongoDB 8 server and the same contract runs against it, each test in a
// fresh database that is dropped afterwards.
if (process.env.MONGO_URL) {
  const { MongoStore } = await import('../src/store/mongo.js');
  storeContract('mongodb', async () => {
    const store = new MongoStore(process.env.MONGO_URL, `upcheck_test_${randomBytes(4).toString('hex')}`);
    await store.init();
    const close = store.close.bind(store);
    store.close = async () => {
      await store.db.dropDatabase();
      await close();
    };
    return store;
  });
}
