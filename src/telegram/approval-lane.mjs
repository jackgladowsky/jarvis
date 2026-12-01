import { AsyncLocalStorage } from 'node:async_hooks';

// grammY's polling loop awaits each update. Yield ONLY a turn waiting for an
// interactive tool, so the same poller can receive its callback. Keep the Pi
// session occupied until the original turn, including final delivery, ends.
export function createApprovalLane({ report = () => {} } = {}) {
  const storage = new AsyncLocalStorage();
  let active;
  return {
    async run(work, busy) {
      if (active) return busy();
      const wake = Promise.withResolvers();
      const slot = { release: wake.resolve, detached: false };
      active = slot;
      const finished = Promise.resolve().then(() => storage.run(slot, work)).catch(e => {
        if (!slot.detached) throw e;
        report(); // the middleware already returned; don't log SDK error payloads
      }).finally(() => { if (active === slot) active = undefined; });
      slot.finished = finished;
      return Promise.race([wake.promise, finished]);
    },
    waitForTap(ask) {
      const slot = storage.getStore();
      if (!slot || active !== slot) throw new Error('No active Telegram turn for Gmail approval');
      slot.detached = true;
      slot.release();
      return ask();
    },
    async drain() { await active?.finished; },
  };
}
