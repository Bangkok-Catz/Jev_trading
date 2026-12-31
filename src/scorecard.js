// Is the forecast any good? Each forecast is written down, then checked against the real price when time is up.
const MIN = 60_000;
export const ENOUGH_FORECASTS = 100;
export const ENOUGH_TRADES = 30;

export class Scorecard {
  constructor(horizonMinutes, saved) {
    this.horizonMinutes = horizonMinutes;
    this.open = {}; // symbol -> { p, mid, dueAt }
    this.results = { right: 0, wrong: 0, flat: 0, missed: 0, squaredError: 0 };
    if (saved) Object.assign(this, saved, { horizonMinutes });
  }

  /** One open forecast per symbol at a time. Overlapping ones would count the same move many times. */
  add(symbol, p, mid, now) {
    if (this.open[symbol]) return;
    this.open[symbol] = { p, mid, dueAt: now + this.horizonMinutes * MIN };
  }

  onQuote(symbol, q, now) {
    const f = this.open[symbol];
    if (!f || now < f.dueAt) return;
    delete this.open[symbol];
    const r = this.results;
    if (now > f.dueAt + 5 * MIN) { r.missed++; return; } // the market closed or the feed dropped
    if (q.mid === f.mid) { r.flat++; return; }
    const up = q.mid > f.mid;
    r.squaredError += (f.p - (up ? 1 : 0)) ** 2;
    if (f.p > 0.5 === up) r.right++; else r.wrong++;
  }

  summary() {
    const { right, wrong, squaredError } = this.results;
    const n = right + wrong;
    const [low, high] = wilson(right, n);
    return { n, right, hitRate: n ? right / n : null, low, high, brier: n ? squaredError / n : null };
  }
}

/** 95% range for a hit rate. */
export function wilson(k, n) {
  if (!n) return [0, 1];
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

/**
 * The plain-language answer to "does it work?". Never claims more than the sample supports.
 * `returns` are percent since the start, after costs.
 */
export function verdict({ jevOn, forecast, trades, returns }) {
  if (!jevOn) {
    return { state: 'off', title: 'Jev is not trading yet', detail: 'Add a Jev key to start its account. The two comparison accounts are running without it.' };
  }
  if (forecast.n < ENOUGH_FORECASTS || trades < ENOUGH_TRADES) {
    return {
      state: 'early', title: 'Too early to tell',
      detail: `${Math.min(forecast.n, ENOUGH_FORECASTS)} of ${ENOUGH_FORECASTS} forecasts checked, ${Math.min(trades, ENOUGH_TRADES)} of ${ENOUGH_TRADES} trades closed. Before that, any profit or loss is mostly luck.`,
    };
  }
  const beatsRules = returns.jev > returns.rules;
  const beatsHold = returns.jev > returns.hold;
  if (returns.jev <= 0) {
    return { state: 'bad', title: 'Losing money after costs', detail: `Jev's account is down ${Math.abs(returns.jev).toFixed(2)}% over ${trades} trades. Do not use real money.` };
  }
  if (!beatsRules || !beatsHold) {
    const winner = !beatsHold ? 'just buying and holding' : 'the same rules without Jev';
    return { state: 'bad', title: 'Up, but not worth it', detail: `Jev made ${returns.jev.toFixed(2)}%, less than ${winner} over the same time.` };
  }
  if (forecast.low <= 0.5) {
    return { state: 'early', title: 'Ahead, but it could be luck', detail: `Jev leads both comparison accounts, yet its forecasts are not clearly better than a coin flip (${Math.round(forecast.hitRate * 100)}% right). Keep it running.` };
  }
  return { state: 'good', title: 'Promising so far', detail: `Jev leads both comparison accounts and ${Math.round(forecast.hitRate * 100)}% of its forecasts were right over ${forecast.n} checks. Past results can still stop.` };
}
