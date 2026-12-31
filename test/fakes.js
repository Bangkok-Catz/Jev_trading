// Stand-ins for Alpaca and TypeSafe, so tests need no network and no keys.
import { createServer } from 'node:http';
import { zstdDecompressSync } from 'node:zlib';

const MIN = 60_000;

export function random(seed) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
}

/** One-minute bars that wander, with an optional push per minute in percent. */
export function makeBars({ start, count, price = 100, drift = 0, noise = 0.05, seed = 1 }) {
  const r = random(seed);
  const bars = [];
  let p = price;
  for (let i = 0; i < count; i++) {
    const o = p;
    const c = o * (1 + (drift + (r() - 0.5) * 2 * noise) / 100);
    const wick = (noise / 200) * r();
    bars.push({ t: start + i * MIN, o, h: Math.max(o, c) * (1 + wick), l: Math.min(o, c) * (1 - wick), c, v: 100 + Math.round(r() * 100) });
    p = c;
  }
  return bars;
}

const listen = (handler) => new Promise((resolve) => {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    try { await handler(req, Buffer.concat(chunks), reply); } catch (err) { reply(500, { error: err.message }); }
  });
  server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
});

/** Answers in TypeSafe's format. `answer(id, body)` gives the probability. Rejects malformed requests. */
export async function fakeTypeSafe(answer, { status } = {}) {
  const requests = [];
  const server = await listen(async (req, raw, reply) => {
    const body = JSON.parse(req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(raw) : raw);
    requests.push({ path: req.url, auth: req.headers.authorization, body });
    if (status) return reply(status, { error: { message: 'made to fail' } });
    if (req.url !== '/v1/systemone' || !body.state || !Object.keys(body.questions ?? {}).length) return reply(400, { error: { message: 'bad request' } });
    const answers = Object.fromEntries(Object.entries(body.questions).map(([id, q]) => [id, { type: q.type, noul: answer(id, body) }]));
    return reply(200, { model: 'fake-jev', answers, usage: { input_tokens: 500, output_tokens: 0 } });
  });
  return { ...server, requests };
}

/** Serves Alpaca's endpoints from a made-up market that keeps moving with the real clock. */
export async function fakeAlpaca({ symbols, needKeys = true, marketOpen = true, news = [], minutes = 300 }) {
  const begin = Math.floor(Date.now() / MIN) * MIN - minutes * MIN;
  const bases = { 'BTC/USD': 64000, 'ETH/USD': 3100, SPY: 612, QQQ: 548, NVDA: 187, TSLA: 402, AAPL: 251, AMD: 173 };
  const drifts = [0.004, -0.003, 0.012, -0.01, 0.001, 0.008, 0.005, -0.004];
  const all = Object.fromEntries(symbols.map((s, i) => [s, makeBars({
    start: begin, count: minutes + 24 * 60, price: bases[s] ?? 100, drift: drifts[i % 8], noise: s.includes('/') ? 0.06 : 0.04, seed: 11 * (i + 1),
  })]));
  const priceNow = (s) => {
    const now = Date.now();
    const b = all[s][Math.floor((now - begin) / MIN)];
    const part = (now % MIN) / MIN;
    return b.o + (b.c - b.o) * part;
  };
  return listen(async (req, _raw, reply) => {
    const url = new URL(req.url, 'http://x');
    const wanted = (url.searchParams.get('symbols') ?? '').split(',').filter((s) => all[s]);
    const crypto = url.pathname.startsWith('/v1beta3/crypto/us/');
    if (!crypto && needKeys && !(req.headers['apca-api-key-id'] && req.headers['apca-api-secret-key'])) return reply(401, { message: 'forbidden.' });
    if (url.pathname.endsWith('/snapshots')) {
      const snaps = Object.fromEntries(wanted.map((s) => {
        const p = priceNow(s);
        const t = new Date().toISOString();
        return [s, { latestTrade: { p, s: 1, t }, latestQuote: { bp: p * 0.9998, ap: p * 1.0002, t }, prevDailyBar: { c: all[s][0].o } }];
      }));
      return reply(200, crypto ? { snapshots: snaps } : snaps);
    }
    if (url.pathname.endsWith('/bars')) {
      const start = Date.parse(url.searchParams.get('start'));
      const end = Math.min(Date.now(), Date.parse(url.searchParams.get('end') ?? '') || Infinity);
      const bars = Object.fromEntries(wanted.map((s) => [s, all[s].filter((b) => b.t >= start && b.t + MIN <= end).map((b) => ({ ...b, t: new Date(b.t).toISOString() }))]));
      return reply(200, { bars, next_page_token: null });
    }
    if (url.pathname === '/v1beta1/news') return reply(200, { news });
    if (url.pathname === '/v2/clock') {
      const at = (h) => new Date(Date.now() + h * 3_600_000).toISOString();
      return reply(200, { timestamp: at(0), is_open: marketOpen, next_open: at(12), next_close: at(marketOpen ? 4 : 18) });
    }
    return reply(404, { message: 'not found' });
  });
}
