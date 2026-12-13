// Yayın sayfasına Server-Sent Events. Yalnız maskelenmiş LiveEvent yazılır.

const KEEP = 30;

export function createSseSink() {
  /** @type {Set<import('node:http').ServerResponse>} */
  const clients = new Set();
  const recent = [];

  const write = (res, ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);

  const ping = setInterval(() => {
    for (const res of clients) res.write(': ping\n\n');
  }, 15000);
  ping.unref();

  return {
    /** GET /stream */
    attach(req, res) {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      res.write('retry: 2000\n\n');
      for (const ev of recent) write(res, ev);
      clients.add(res);
      req.on('close', () => clients.delete(res));
    },

    send(ev) {
      recent.push(ev);
      if (recent.length > KEEP) recent.shift();
      for (const res of clients) write(res, ev);
    },

    close() {
      clearInterval(ping);
      for (const res of clients) res.end();
      clients.clear();
    },
  };
}
