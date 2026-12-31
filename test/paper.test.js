import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TRADING } from '../src/config.js';
import { PaperAccount } from '../src/paper.js';

const near = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not close to ${b}`);
const q = (bid, ask = bid, extra = {}) => ({ bid, ask, mid: (bid + ask) / 2, ...extra });
const account = () => { const a = new PaperAccount('t', 10_000, TRADING); a.startDay('d1'); return a; };

test('a round trip at an unchanged price loses exactly the costs', () => {
  const a = account();
  a.order('BTC/USD', 'buy', 'r', 0, { stopPct: 2 });
  a.onQuote('BTC/USD', q(99.95, 100.05), 1);
  a.order('BTC/USD', 'sell', 'r', 2);
  a.onQuote('BTC/USD', q(99.95, 100.05), 3);
  assert.equal(a.trades.length, 1);
  assert.deepEqual(a.positions, {});
  near(a.equity(), 10_000 - a.feesPaid - a.costsPaid);
  near(a.trades[0].pnl, a.cash - 10_000);
  assert.ok(a.feesPaid > 0 && a.costsPaid > 0);
});

test('an order never fills on the quote it was decided on', () => {
  const a = account();
  a.order('SPY', 'buy', 'r', 5, { stopPct: 1 });
  a.onQuote('SPY', q(100), 5);
  assert.deepEqual(a.positions, {});
  a.onQuote('SPY', q(101), 6);
  assert.ok(a.positions.SPY.entry > 101);
});

test('an order that waited too long is dropped', () => {
  const a = account();
  a.order('SPY', 'buy', 'r', 0, { stopPct: 1 });
  a.onQuote('SPY', q(100), TRADING.orderExpiresSeconds * 1000 + 1);
  assert.deepEqual(a.positions, {});
  assert.equal(a.orders.length, 0);
});

test('hitting the stop loses about the planned risk', () => {
  const a = account();
  a.order('SPY', 'buy', 'r', 0, { stopPct: 4 });
  a.onQuote('SPY', q(100), 1);
  a.onQuote('SPY', q(a.positions.SPY.stop), 2);
  assert.equal(a.trades[0].reasonOut, 'Hit the stop');
  near(a.trades[0].pnl, -10_000 * TRADING.riskPerTrade, 1);
});

test('a gap through the stop fills at the worse price, not at the stop', () => {
  const a = account();
  a.order('SPY', 'buy', 'r', 0, { stopPct: 4 });
  a.onQuote('SPY', q(100), 1);
  a.onQuote('SPY', q(80), 2);
  assert.ok(a.trades[0].exit < 80);
});

test('when one bar touches both the stop and the target, the stop wins', () => {
  const a = account();
  a.order('SPY', 'buy', 'r', 0, { stopPct: 1 });
  a.onQuote('SPY', q(100), 1);
  a.onQuote('SPY', q(100, 100, { low: 90, high: 110 }), 2);
  assert.equal(a.trades[0].reasonOut, 'Hit the stop');
});

test('position size is capped and never spends more than the cash', () => {
  const a = account();
  a.order('SPY', 'buy', 'r', 0, { stopPct: 0.1 });
  a.onQuote('SPY', q(100), 1);
  assert.ok(a.positions.SPY.cost <= 10_000 * TRADING.maxPositionShare + 1e-6);
  const b = account();
  b.order('BTC/USD', 'buy', 'r', 0, { notional: 50_000 });
  b.onQuote('BTC/USD', q(100), 1);
  near(b.cash, 0);
});

test('the daily loss limit closes everything and blocks new trades until the next day', () => {
  const a = account();
  a.order('SPY', 'buy', 'r', 0, { notional: 9_000 });
  a.onQuote('SPY', q(100), 1);
  a.onQuote('SPY', q(95), 2);
  assert.equal(a.checkDailyLoss(2), true);
  a.onQuote('SPY', q(95), 3);
  assert.deepEqual(a.positions, {});
  assert.equal(a.cannotOpen('QQQ', 4, 1, null), 'Daily loss limit hit');
  a.startDay('d2');
  assert.equal(a.cannotOpen('QQQ', 5, 1, null), null);
});

test('entries are refused for a wide spread, near the close, and while cooling off', () => {
  const a = account();
  assert.equal(a.cannotOpen('SPY', 0, 999, null), 'Spread too wide');
  assert.equal(a.cannotOpen('SPY', 0, 1, 10), 'Too close to the bell');
  a.cooldown.SPY = 10;
  assert.equal(a.cannotOpen('SPY', 5, 1, null), 'Cooling off after the last trade');
});

test('a saved account loads back identical', () => {
  const a = account();
  a.order('SPY', 'buy', 'r', 0, { stopPct: 1 });
  a.onQuote('SPY', q(100), 1);
  const b = new PaperAccount('t', 10_000, TRADING, JSON.parse(JSON.stringify(a)));
  assert.equal(b.equity(), a.equity());
  assert.deepEqual(b.positions, a.positions);
});
