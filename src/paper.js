// A fake-money account. Fills are pessimistic on purpose: buy at the ask, sell at the bid, then slippage, then fees.
import { isCrypto } from './config.js';

const MIN = 60_000;

export class PaperAccount {
  constructor(name, startCash, rules, saved) {
    this.name = name;
    this.rules = rules;
    this.startCash = startCash;
    this.cash = startCash;
    this.positions = {}; // symbol -> { qty, entry, cost, stop, target, openedAt, reason, mark }
    this.orders = []; // { symbol, side, reason, placedAt, stopPct, notional? }
    this.trades = []; // closed round trips, oldest first
    this.feesPaid = 0;
    this.costsPaid = 0; // spread and slippage, measured against the midpoint
    this.cooldown = {}; // symbol -> ms
    this.day = { key: '', startEquity: startCash, halted: false };
    if (saved) {
      const { rules: _ignored, name: _name, ...rest } = saved;
      Object.assign(this, rest);
    }
  }

  feeRate(symbol) { return (isCrypto(symbol) ? this.rules.cryptoFeeBps : this.rules.stockFeeBps) / 10_000; }

  equity() {
    let total = this.cash;
    for (const p of Object.values(this.positions)) total += p.qty * p.mark;
    return total;
  }

  startDay(key) {
    if (this.day.key === key) return;
    this.day = { key, startEquity: this.equity(), halted: false };
  }

  /** Percent distance to the stop: wide enough for normal swings and for the cost of the round trip. */
  stopPct(symbol, swing, spreadBps) {
    const roundTripPct = (2 * this.feeRate(symbol) * 10_000 + spreadBps + 2 * this.rules.slippageBps) / 100;
    return Math.max(this.rules.minStopPct, this.rules.stopInSwings * swing, 1.5 * roundTripPct);
  }

  /** Why a new position is not allowed, or null. */
  cannotOpen(symbol, now, spreadBps, minutesToClose) {
    const r = this.rules;
    if (this.day.halted) return 'Daily loss limit hit';
    if (this.positions[symbol] || this.orders.some((o) => o.symbol === symbol)) return 'Already in';
    if ((this.cooldown[symbol] ?? 0) > now) return 'Cooling off after the last trade';
    if (Object.keys(this.positions).length + this.orders.filter((o) => o.side === 'buy').length >= r.maxOpenPositions) return 'Enough open positions';
    if (spreadBps > r.maxSpreadBps) return 'Spread too wide';
    if (minutesToClose !== null && minutesToClose <= r.noEntryMinutesBeforeClose) return 'Too close to the bell';
    return null;
  }

  /** Orders wait for the next quote, so a decision can never be filled at the price it was based on. */
  order(symbol, side, reason, now, extra = {}) {
    if (this.orders.some((o) => o.symbol === symbol && o.side === side)) return;
    if (side === 'sell' && !this.positions[symbol]) return;
    this.orders.push({ symbol, side, reason, placedAt: now, ...extra });
  }

  /**
   * Apply one new quote. `low` and `high` are the extremes since the last quote (replay only).
   * Order: fill what is waiting, then check the stop, then the target. When one bar touches both, the stop wins.
   */
  onQuote(symbol, q, now) {
    const waiting = this.orders.filter((o) => o.symbol === symbol && now > o.placedAt);
    this.orders = this.orders.filter((o) => !waiting.includes(o));
    for (const o of waiting) {
      if (now - o.placedAt > this.rules.orderExpiresSeconds * 1000 && !o.patient) continue;
      if (o.side === 'buy') this.#buy(symbol, q, now, o);
      else this.#sell(symbol, q.bid, q, now, o.reason);
    }
    const p = this.positions[symbol];
    if (!p) return;
    p.mark = q.bid;
    if (p.stop && (q.low ?? q.bid) <= p.stop) this.#sell(symbol, Math.min(p.stop, q.bid), q, now, 'Hit the stop');
    else if (p.target && (q.high ?? q.bid) >= p.target) this.#sell(symbol, Math.max(p.target, q.bid), q, now, 'Hit the target');
  }

  /** Down too much today: queue exits for everything and stop opening. Returns true on the moment it trips. */
  checkDailyLoss(now) {
    if (this.day.halted || this.equity() > this.day.startEquity * (1 - this.rules.dailyLossLimit)) return false;
    this.day.halted = true;
    this.orders = this.orders.filter((o) => o.side === 'sell');
    for (const s of Object.keys(this.positions)) this.order(s, 'sell', 'Daily loss limit', now, { patient: true });
    return true;
  }

  #buy(symbol, q, now, o) {
    if (this.positions[symbol]) return;
    const r = this.rules;
    const price = q.ask * (1 + r.slippageBps / 10_000);
    const fee = this.feeRate(symbol);
    const equity = this.equity();
    const wanted = o.notional ?? Math.min((equity * r.riskPerTrade) / (o.stopPct / 100), equity * r.maxPositionShare);
    const notional = Math.min(wanted, this.cash / (1 + fee));
    if (notional < 1) return;
    const qty = notional / price;
    const fees = notional * fee;
    this.cash -= notional + fees;
    this.feesPaid += fees;
    this.costsPaid += qty * (price - q.mid);
    this.positions[symbol] = {
      qty, entry: price, cost: notional + fees, openedAt: now, reason: o.reason, mark: q.bid,
      stop: o.stopPct ? price * (1 - o.stopPct / 100) : null,
      target: o.stopPct ? price * (1 + (o.stopPct * r.targetInStops) / 100) : null,
    };
  }

  #sell(symbol, bid, q, now, reason) {
    const p = this.positions[symbol];
    if (!p) return;
    const price = bid * (1 - this.rules.slippageBps / 10_000);
    const gross = p.qty * price;
    const fees = gross * this.feeRate(symbol);
    this.cash += gross - fees;
    this.feesPaid += fees;
    this.costsPaid += p.qty * (q.mid - q.bid + bid - price);
    delete this.positions[symbol];
    this.orders = this.orders.filter((o) => o.symbol !== symbol);
    this.cooldown[symbol] = now + this.rules.cooldownMinutes * MIN;
    const pnl = gross - fees - p.cost;
    this.trades.push({
      symbol, qty: p.qty, entry: p.entry, exit: price, openedAt: p.openedAt, closedAt: now,
      pnl, pnlPct: (pnl / p.cost) * 100, reasonIn: p.reason, reasonOut: reason,
    });
  }
}
