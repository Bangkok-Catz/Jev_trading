import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { Jev } from '../src/jev.js';
import { savedPage, savedView } from '../src/online.js';
import { replay } from '../src/replay.js';
import { fakeTypeSafe, makeBars } from './fakes.js';

test('a saved run shows the same money, trades and forecasts as the run itself', async (t) => {
  const api = await fakeTypeSafe((id) => ({ climbing: 0.9, higher: 0.7 })[id] ?? 0.1);
  t.after(api.close);
  const config = { ...loadConfig(), symbols: ['BTC/USD'] };
  const jev = new Jev({ apiKey: 'test-key', baseUrl: api.url, model: 'jev-latest', maxCallsPerDay: 1e6 });
  const bars = new Map([['BTC/USD', makeBars({ start: Date.UTC(2026, 0, 5, 15), count: 400, drift: 0.02 })]]);
  const engine = await replay({ config, jev, bars });
  assert.ok(engine.accounts.jev.trades.length > 0);

  const before = JSON.stringify(engine.save());
  const shown = savedView(JSON.parse(before), { kind: 'replay', config: loadConfig(), bars });
  assert.equal(JSON.stringify(engine.save()), before, 'the run itself is untouched');
  for (const name of ['jev', 'rules', 'hold']) {
    assert.equal(shown.accounts[name].equity, engine.accounts[name].equity());
    assert.equal(shown.accounts[name].tradeCount, engine.accounts[name].trades.length);
  }
  assert.deepEqual(shown.forecasts.jev, engine.scores.jev.summary());
  assert.deepEqual(shown.verdict, engine.verdict());
  assert.equal(shown.jev.on, true);
  assert.equal(shown.curve.at(-1)[1], engine.returns().jev, 'the chart ends on the total shown beside it');
  assert.equal(shown.saved.to, shown.curve.at(-1)[0]);
  assert.ok(!JSON.stringify(shown).includes('test-key'));
});

test('the online page lists the saved runs, and the local page still asks the running bot', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const page = savedPage(html, [{ name: 'Past days', file: 'runs/replay.json' }]);
  assert.match(html, /const RUNS = null;/);
  assert.match(page, /const RUNS = \[\{"name":"Past days","file":"runs\/replay.json"\}\];/);
  assert.throws(() => savedPage('<html></html>', []));
});
