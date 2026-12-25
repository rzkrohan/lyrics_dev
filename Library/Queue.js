function createQueue(limit, maxWaiting) {
  let running = 0;
  const waiting = [];
  function release() {
    running--;
    pump();
  }
  function pump() {
    while (running < limit && waiting.length) {
      const w = waiting.shift();
      running++;
      w.grant(release);
    }
    waiting.forEach((w, i) => w.notify(i + 1));
  }
  return {
    stats: () => ({ running, waiting: waiting.length }),
    acquire(notify = () => {}, ctl = {}) {
      return new Promise((resolve, reject) => {
        if (running < limit) {
          running++;
          return resolve(release);
        }
        if (waiting.length >= maxWaiting) {
          const e = new Error('Server sedang sibuk, antrean penuh. Coba lagi sebentar.');
          e.statusCode = 503;
          return reject(e);
        }
        const entry = { grant: resolve, notify };
        waiting.push(entry);
        ctl.cancel = () => {
          const i = waiting.indexOf(entry);
          if (i >= 0) {
            waiting.splice(i, 1);
            const e = new Error('Dibatalkan oleh klien');
            e.statusCode = 499;
            reject(e);
            waiting.forEach((w, j) => w.notify(j + 1));
          }
        };
        notify(waiting.length);
      });
    },
  };
}
module.exports = { createQueue };
