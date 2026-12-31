import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toQuote } from '../src/alpaca.js';
import { features } from '../src/features.js';
import { buildQuestions, buildState, decide, describeCandle } from '../src/questions.js';
import { ruleAnswers } from '../src/rules.js';
import { Scorecard, verdict, wilson } from '../src/scorecard.js';
import { makeBars } from './fakes.js';

const MIN = 60_000;
const calm = { climbing: 0.5, choppy: 0.5, stretched: 0.1, fading: 0.1, higher: 0.5 };

test('the decision table', () => {
  const act = (a, holding = false) => decide({ ...calm, ...a }, holding).action;
  assert.equal(act({}), 'hold');
  assert.equal(act({ climbing: 0.9, higher: 0.6 }), 'buy');
  assert.equal(act({ climbing: 0.9, higher: 0.4 }), 'hold');
  assert.equal(act({ climbing: 0.9, higher: 0.6, stretched: 0.8 }), 'hold');
  assert.equal(act({ climbing: 0.9, higher: 0.6, bad_news: 0.9 }), 'hold');
  assert.equal(act({ good_news: 0.9, higher: 0.6, choppy: 0.9 }), 'buy');
  assert.equal(act({}, true), 'hold');
  assert.equal(act({ climbing: 0.1, higher: 0.4 }, true), 'sell');
  assert.equal(act({ bad_news: 0.9 }, true), 'sell');
  assert.equal(act({ climbing: 0.9, fading: 0.9 }, true), 'hold');
});

test('features ignore bars that have not finished', () => {
  const bars = makeBars({ start: 0, count: 60 });
  const quote = { bid: 100, ask: 100, mid: 100 };
  const now = 50 * MIN;
  const poisoned = bars.map((b) => (b.t + MIN > now ? { ...b, h: 9e9, c: 9e9, v: 9e9 } : b));
  assert.deepEqual(features(poisoned, quote, now), features(bars, quote, now));
});

test('features need 30 minutes of recent bars', () => {
  const quote = { bid: 100, ask: 100, mid: 100 };
  assert.equal(features(makeBars({ start: 0, count: 29 }), quote, 29 * MIN), null);
  assert.ok(features(makeBars({ start: 0, count: 30 }), quote, 30 * MIN));
  assert.equal(features(makeBars({ start: 0, count: 30 }), quote, 90 * MIN), null);
});

test('what Jev sees has no dates, no raw prices, and mentions news only when there is some', () => {
  const start = Date.UTC(2026, 0, 5, 15);
  const bars = makeBars({ start, count: 90, price: 54321 });
  const now = start + 90 * MIN;
  const f = features(bars, { bid: 54321, ask: 54321, mid: 54321 }, now);
  const state = buildState('BTC/USD', 'cryptocurrency', f, [], now);
  assert.doesNotMatch(JSON.stringify(state), /2026|543\d\d/);
  assert.equal(state.candles.list.length, 13);
  assert.doesNotMatch(JSON.stringify(state), /NaN|undefined|null/);
  assert.equal('news' in state, false);
  assert.equal('good_news' in buildQuestions('BTC/USD', 15, false), false);
  assert.equal('good_news' in buildQuestions('BTC/USD', 15, true), true);
});

test('candles are described the way a person would', () => {
  const before = [{ o: 100, h: 100.2, l: 99.8, c: 100 }];
  assert.equal(describeCandle({ o: 100, h: 101, l: 100, c: 101 }, before, 0.4), 'sharp rise, closed near its high, new high');
  assert.equal(describeCandle({ o: 100, h: 100, l: 99.6, c: 99.6 }, before, 0.4), 'clear fall, closed near its low, new low');
  assert.equal(describeCandle({ o: 100, h: 100.1, l: 99.9, c: 100 }, before, 0.4), 'about unchanged');
});

test('the no-AI rules can tell a climb from a slide', () => {
  const at = (drift) => {
    const bars = makeBars({ start: 0, count: 90, drift, noise: 0.03 });
    const p = bars.at(-1).c;
    return ruleAnswers(features(bars, { bid: p, ask: p, mid: p }, 90 * MIN));
  };
  const up = at(0.05);
  const down = at(-0.05);
  assert.ok(up.climbing > 0.7 && up.higher > 0.5);
  assert.ok(down.climbing < 0.3 && down.higher < 0.5);
  for (const v of [...Object.values(up), ...Object.values(down)]) assert.ok(v >= 0 && v <= 1);
});

test('a broken stock quote falls back to the last trade', () => {
  const t = '2026-01-05T15:00:00Z';
  const trade = { latestTrade: { p: 100, t } };
  assert.equal(toQuote({ ...trade, latestQuote: { bp: 60, ap: 101, t } }).mid, 100);
  assert.equal(toQuote({ ...trade, latestQuote: { bp: 0, ap: 101, t } }).mid, 100);
  assert.equal(toQuote({ ...trade, latestQuote: { bp: 99.99, ap: 100.03, t } }).bid, 99.99);
  assert.equal(toQuote({}), null);
});

test('forecasts are checked once, on time, and never overlap', () => {
  const c = new Scorecard(15);
  c.add('SPY', 0.8, 100, 0);
  c.add('SPY', 0.1, 100, MIN); // ignored, one is already open
  c.onQuote('SPY', { mid: 105 }, 14 * MIN); // too early
  assert.equal(c.summary().n, 0);
  c.onQuote('SPY', { mid: 101 }, 15 * MIN);
  assert.deepEqual([c.summary().n, c.summary().right], [1, 1]);
  c.add('SPY', 0.8, 100, 20 * MIN);
  c.onQuote('SPY', { mid: 90 }, 60 * MIN); // far too late to be fair
  assert.equal(c.summary().n, 1);
  assert.equal(c.results.missed, 1);
});

test('the verdict does not overclaim', () => {
  const v = (n, rate, trades, returns, jevOn = true) => {
    const [low, high] = wilson(n * rate, n);
    return verdict({ jevOn, forecast: { n, hitRate: rate, low, high }, trades, returns }).state;
  };
  assert.equal(v(20, 1, 5, { jev: 50, rules: 0, hold: 0 }), 'early');
  assert.equal(v(500, 0.6, 100, { jev: -1, rules: -5, hold: -9 }), 'bad');
  assert.equal(v(500, 0.6, 100, { jev: 2, rules: 1, hold: 3 }), 'bad');
  assert.equal(v(200, 0.52, 100, { jev: 5, rules: 1, hold: 3 }), 'early');
  assert.equal(v(500, 0.6, 100, { jev: 5, rules: 1, hold: 3 }), 'good');
  assert.equal(v(0, 0, 0, { jev: 0, rules: 0, hold: 0 }, false), 'off');
});
