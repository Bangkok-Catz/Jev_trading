import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Alpaca } from '../src/alpaca.js';
import { TRADING } from '../src/config.js';
import { Engine } from '../src/engine.js';
import { Jev } from '../src/jev.js';
import { askAhead, replay } from '../src/replay.js';
import { fakeAlpaca, fakeTypeSafe, makeBars } from './fakes.js';

const MIN = 60_000;
const config = (symbols) => ({ symbols, startCash: 10_000, horizonMinutes: 15, trading: TRADING });
const jevAt = (url, extra = {}) => new Jev({ apiKey: 'test-key', baseUrl: url, model: 'jev-latest', maxCallsPerDay: 1e6, ...extra });
const off = () => new Jev({ apiKey: '', model: 'jev-latest', maxCallsPerDay: 1 });
const always = () => ({ open: true, minutesToClose: null });
const quote = (p, t) => ({ bid: p * 0.9999, ask: p * 1.0001, mid: p, t });

test('a request reaches Jev in the real SDK format and its answers cause the trade', async (t) => {
  const api = await fakeTypeSafe((id) => ({ climbing: 0.9, higher: 0.7 })[id] ?? 0.1);
  t.after(api.close);
  const start = Date.UTC(2026, 0, 5, 15);
  const engine = new Engine({ config: config(['BTC/USD']), jev: jevAt(api.url), session: always });
  engine.addBars('BTC/USD', makeBars({ start, count: 60 }));
  const now = start + 60 * MIN;
  engine.onQuotes(new Map([['BTC/USD', quote(100, now)]]), now);
  await engine.decide(now);
  assert.equal(api.requests[0].auth, 'Bearer test-key');
  assert.equal(api.requests[0].body.model, 'jev-latest');
  assert.deepEqual(Object.keys(api.requests[0].body.questions), ['climbing', 'choppy', 'stretched', 'fading', 'higher']);
  assert.deepEqual(engine.accounts.jev.positions, {}, 'must wait for the next quote');
  engine.onQuotes(new Map([['BTC/USD', quote(100, now + 10_000)]]), now + 10_000);
  assert.equal(engine.accounts.jev.positions['BTC/USD'].reason, 'Steady climb');
});

test('when Jev is down nothing is bought, the error is shown, and stops still work', async (t) => {
  const api = await fakeTypeSafe(null, { status: 401 });
  t.after(api.close);
  const start = Date.UTC(2026, 0, 5, 15);
  const jev = jevAt(api.url);
  const engine = new Engine({ config: config(['BTC/USD']), jev, session: always });
  engine.addBars('BTC/USD', makeBars({ start, count: 60 }));
  const now = start + 60 * MIN;
  engine.onQuotes(new Map([['BTC/USD', quote(100, now)]]), now);
  engine.accounts.jev.order('BTC/USD', 'buy', 'earlier', now, { stopPct: 1 });
  engine.onQuotes(new Map([['BTC/USD', quote(100, now + 1)]]), now + 1);
  await engine.decide(now + 2);
  assert.equal(engine.reads['BTC/USD'].jevError, 'Jev rejected the API key');
  assert.equal(engine.reads['BTC/USD'].jev, undefined);
  assert.equal(engine.accounts.jev.orders.length, 0);
  engine.onQuotes(new Map([['BTC/USD', quote(98, now + 3)]]), now + 3);
  assert.equal(engine.accounts.jev.trades[0].reasonOut, 'Hit the stop');
  await engine.decide(now + 4);
  assert.equal(api.requests.length, 1, 'a rejected key is not retried every minute');
});

test('the daily request limit holds', async (t) => {
  const api = await fakeTypeSafe(() => 0.5);
  t.after(api.close);
  const start = Date.UTC(2026, 0, 5, 15);
  const engine = new Engine({ config: config(['BTC/USD']), jev: jevAt(api.url, { maxCallsPerDay: 2 }), session: always });
  await replay({ config: engine.config, jev: engine.jev, bars: new Map([['BTC/USD', makeBars({ start, count: 120 })]]) });
  assert.equal(api.requests.length, 2);
});

test('asking Jev ahead of time gives the same replay as asking in turn', async (t) => {
  // An answer that depends on the question, so a mixed-up lookup would show.
  const api = await fakeTypeSafe((id, b) => { let h = 7; for (const c of JSON.stringify(b.state) + id) h = (h * 31 + c.charCodeAt(0)) % 997; return h / 997; });
  t.after(api.close);
  const run = { config: config(['BTC/USD', 'ETH/USD']), everyMinutes: 5, bars: new Map([
    ['BTC/USD', makeBars({ start: Date.UTC(2026, 0, 5), count: 500, noise: 0.1 })],
    ['ETH/USD', makeBars({ start: Date.UTC(2026, 0, 5), count: 500, noise: 0.1, seed: 4 })],
  ]) };
  const inTurn = await replay({ ...run, jev: jevAt(api.url) });
  const ahead = await askAhead({ ...run, jev: jevAt(api.url) });
  const fast = await replay({ ...run, jev: ahead.jev });
  assert.ok(inTurn.accounts.jev.trades.length > 3);
  assert.deepEqual(fast.accounts.jev.trades, inTurn.accounts.jev.trades);
  assert.deepEqual(fast.scores.jev.summary(), inTurn.scores.jev.summary());
});

test('a stale price is never traded on', async () => {
  const engine = new Engine({ config: config(['BTC/USD']), jev: off(), session: always });
  const now = Date.UTC(2026, 0, 5, 15);
  engine.onQuotes(new Map([['BTC/USD', quote(100, now - 10 * MIN)]]), now);
  await engine.decide(now);
  assert.equal(engine.reads['BTC/USD'].waiting, 'No fresh price');
  assert.deepEqual(engine.accounts.hold.positions, {});
});

test('a replay cannot see the future', async () => {
  const start = Date.UTC(2026, 0, 5, 0);
  const bars = makeBars({ start, count: 600, drift: 0.01, noise: 0.08, seed: 5 });
  const cut = start + 400 * MIN;
  const changed = bars.map((b) => (b.t >= cut ? { ...b, o: b.o * 3, h: b.h * 3, l: b.l * 3, c: b.c * 3 } : b));
  const run = async (list) => {
    const e = await replay({ config: config(['BTC/USD']), jev: off(), bars: new Map([['BTC/USD', list]]) });
    return e.accounts.rules.trades.filter((x) => x.closedAt < cut);
  };
  const a = await run(bars);
  assert.ok(a.length > 0, 'the test needs some trades to compare');
  assert.deepEqual(await run(changed), a);
});

test('stocks are flat by the close, and premarket bars are ignored', async (t) => {
  const api = await fakeTypeSafe((id) => ({ climbing: 0.9, higher: 0.9 })[id] ?? 0.1);
  t.after(api.close);
  const midnight = Date.UTC(2026, 0, 5, 5); // Monday 00:00 in New York
  const bars = makeBars({ start: midnight + 8 * 60 * MIN, count: 480, noise: 0.01 }); // 8:00 to 16:00
  const e = await replay({ config: config(['SPY']), jev: jevAt(api.url), bars: new Map([['SPY', bars]]) });
  assert.deepEqual(e.accounts.jev.positions, {});
  assert.equal(e.accounts.jev.trades.at(-1).reasonOut, 'End of day');
  assert.ok(e.accounts.jev.trades[0].openedAt >= midnight + 10 * 60 * MIN);
  assert.ok(e.accounts.hold.positions.SPY, 'buy and hold keeps its shares overnight');
});

test('a restart carries on where it stopped', async () => {
  const start = Date.UTC(2026, 0, 5, 0);
  const cfg = config(['BTC/USD']);
  const e = await replay({ config: cfg, jev: off(), bars: new Map([['BTC/USD', makeBars({ start, count: 400, drift: 0.01, noise: 0.08 })]]) });
  const back = new Engine({ config: cfg, jev: off(), session: always, saved: JSON.parse(JSON.stringify(e.save())) });
  assert.deepEqual(back.returns(), e.returns());
  assert.deepEqual(back.scores.rules.summary(), e.scores.rules.summary());
});

test('the Alpaca reader understands quotes, bars and hours, and needs keys only for stocks', async (t) => {
  const market = await fakeAlpaca({ symbols: ['BTC/USD', 'SPY'] });
  t.after(market.close);
  const open = new Alpaca({ dataUrl: market.url, paperUrl: market.url, stockFeed: 'iex' });
  assert.ok((await open.quotes(['BTC/USD'])).get('BTC/USD').mid > 0);
  await assert.rejects(open.quotes(['SPY']), /401/);
  const keyed = new Alpaca({ keyId: 'a', secret: 'b', dataUrl: market.url, paperUrl: market.url, stockFeed: 'iex' });
  assert.equal((await keyed.quotes(['BTC/USD', 'SPY'])).size, 2);
  assert.ok((await keyed.bars(['BTC/USD', 'SPY'], Date.now() - 60 * MIN)).get('SPY').length > 50);
  assert.equal((await keyed.clock()).open, true);
});

test('no code can send an order or reach a real-money account', () => {
  const dir = new URL('../src/', import.meta.url);
  for (const f of readdirSync(dir)) {
    const code = readFileSync(new URL(f, dir), 'utf8');
    assert.doesNotMatch(code, /\/v2\/orders|\/\/api\.alpaca\.markets|method:\s*'(POST|PUT|PATCH|DELETE)'/, f);
  }
});
