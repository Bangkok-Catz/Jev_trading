// Turns raw bars into facts. All arithmetic happens here, in code, because Jev judges and does not calculate.

const MIN = 60_000;
export const MIN_BARS = 30;
export const WINDOW_BARS = 240;

const pct = (from, to) => ((to - from) / from) * 100;

export function fiveMinuteCandles(bars) {
  const groups = new Map();
  for (const b of bars) {
    const key = Math.floor(b.t / (5 * MIN)) * 5 * MIN;
    const g = groups.get(key);
    if (!g) groups.set(key, { t: key, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
    else { g.h = Math.max(g.h, b.h); g.l = Math.min(g.l, b.l); g.c = b.c; g.v += b.v; }
  }
  return [...groups.values()];
}

/**
 * @param bars one-minute bars, oldest first
 * @param quote { bid, ask, mid }
 * @param now ms. Bars that are not finished by `now` are ignored, so a replay can never see the future.
 */
export function features(bars, quote, now) {
  const done = bars.filter((b) => b.t + MIN <= now).slice(-WINDOW_BARS);
  if (done.length < MIN_BARS) return null;
  if (now - done.at(-1).t > 10 * MIN) return null; // the tape went quiet, there is nothing current to judge

  const price = quote.mid;
  const closeBefore = (minutes) => {
    const cutoff = now - minutes * MIN;
    let found = done[0];
    for (const b of done) { if (b.t + MIN <= cutoff) found = b; else break; }
    return found.c;
  };
  const candles = fiveMinuteCandles(done).slice(-13);
  const swings = candles.slice(-12).map((c) => ((c.h - c.l) / c.c) * 100);
  const volume = done.reduce((s, b) => s + b.v, 0);
  const vwap = volume > 0
    ? done.reduce((s, b) => s + ((b.h + b.l + b.c) / 3) * b.v, 0) / volume
    : done.reduce((s, b) => s + b.c, 0) / done.length;
  const high = Math.max(price, ...done.map((b) => b.h));
  const low = Math.min(price, ...done.map((b) => b.l));
  const recentVolume = done.slice(-15).reduce((s, b) => s + b.v, 0) / 15;
  const averageVolume = volume / done.length;

  return {
    price,
    change5: pct(closeBefore(5), price),
    change15: pct(closeBefore(15), price),
    change60: pct(closeBefore(60), price),
    fromAverage: pct(vwap, price),
    rangePosition: high > low ? (price - low) / (high - low) : 0.5,
    relativeVolume: averageVolume > 0 ? recentVolume / averageVolume : 1,
    swing: swings.reduce((a, b) => a + b, 0) / swings.length,
    spreadBps: ((quote.ask - quote.bid) / quote.mid) * 10_000,
    candles,
    windowMinutes: Math.round((now - done[0].t) / MIN),
  };
}
