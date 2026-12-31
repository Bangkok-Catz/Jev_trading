// The same questions answered by plain arithmetic, with no AI.
// This is the account Jev has to beat: same table, same costs, same prices.

const clamp = (x) => Math.min(1, Math.max(0, x));
const ramp = (x, from, to) => clamp((x - from) / (to - from));

export function ruleAnswers(f) {
  const closes = f.candles.map((c) => c.c);
  let path = 0;
  for (let i = 1; i < closes.length; i++) path += Math.abs(closes[i] - closes[i - 1]);
  const net = closes.at(-1) - closes[0];
  const progress = path > 0 ? net / path : 0; // +1 straight up, 0 no progress, -1 straight down
  const latest = f.candles.at(-1);
  const body = ((latest.c - latest.o) / latest.o) * 100;
  const closeInCandle = (list) => {
    const xs = list.filter((c) => c.h > c.l).map((c) => (c.c - c.l) / (c.h - c.l));
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0.5;
  };
  return {
    climbing: ramp(progress, -0.1, 0.5),
    choppy: 1 - ramp(Math.abs(progress), 0.05, 0.4),
    stretched: ramp(f.swing > 0 ? body / f.swing : 0, 1.2, 2.6),
    fading: 1 - ramp(closeInCandle(f.candles.slice(-3)), 0.2, 0.6),
    higher: clamp(0.5 + 0.25 * Math.tanh(f.swing > 0 ? f.change15 / (2 * f.swing) : 0)),
  };
}
