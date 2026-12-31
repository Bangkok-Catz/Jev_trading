// Run past days through the same engine at full speed.
//   npm run replay -- --days 5 --symbols BTC/USD,ETH/USD --every 5
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Alpaca } from './alpaca.js';
import { isCrypto, JEV_DOLLARS_PER_MILLION_TOKENS, loadConfig } from './config.js';
import { dayKey, Engine, inRegularHours } from './engine.js';
import { Jev } from './jev.js';

const MIN = 60_000;
// Bars carry no quotes, so assume a spread. Half of this is paid on each side. Live BTC and ETH quotes were about 2.
const ASSUMED_SPREAD_BPS = { crypto: 4, stock: 3 };

/** @param bars Map(symbol -> one-minute bars, oldest first) */
export async function replay({ config, jev, bars, news = [], everyMinutes = 5, onProgress }) {
  const closes = new Map(); // "symbol day" -> when that day's last regular bar ended, which handles half days
  const minutes = new Map(); // t -> [[symbol, bar]]
  for (const [symbol, list] of bars) {
    for (const b of list) {
      if (!isCrypto(symbol)) {
        if (!inRegularHours(b.t)) continue;
        closes.set(`${symbol} ${dayKey(b.t)}`, b.t + MIN);
      }
      if (!minutes.has(b.t)) minutes.set(b.t, []);
      minutes.get(b.t).push([symbol, b]);
    }
  }
  const session = (symbol, now) => {
    if (isCrypto(symbol)) return { open: true, minutesToClose: null };
    const close = closes.get(`${symbol} ${dayKey(now)}`);
    return { open: close !== undefined && now <= close, minutesToClose: close === undefined ? null : (close - now) / MIN };
  };
  const engine = new Engine({ config, jev, session });
  engine.addNews(news);
  const times = [...minutes.keys()].sort((a, b) => a - b);
  for (const [i, t] of times.entries()) {
    const list = minutes.get(t);
    const quote = (symbol, price, at, extra) => {
      const half = (isCrypto(symbol) ? ASSUMED_SPREAD_BPS.crypto : ASSUMED_SPREAD_BPS.stock) / 20_000;
      return { bid: price * (1 - half), ask: price * (1 + half), mid: price, last: price, t: at, prevClose: null, ...extra };
    };
    // Waiting orders fill at this bar's open, then stops and targets are tested against its low and high.
    engine.onQuotes(new Map(list.map(([s, b]) => [s, quote(s, b.o, t + 1, { low: b.l, high: b.h })])), t + 1);
    for (const [s, b] of list) engine.addBars(s, [b]);
    engine.onQuotes(new Map(list.map(([s, b]) => [s, quote(s, b.c, t + MIN)])), t + MIN);
    if (((t + MIN) / MIN) % everyMinutes === 0) await engine.decide(t + MIN);
    if (onProgress && i % 500 === 0) onProgress(i / times.length);
  }
  return engine;
}

/**
 * Ask Jev everything a replay will need, many at a time, then hand back a stand-in that looks the answers up.
 * What Jev is asked depends only on the market, never on the account, so the replay comes out the same as asking in turn.
 */
export async function askAhead({ config, jev, bars, news, everyMinutes, atOnce = 12, onProgress }) {
  const key = (state, questions) => JSON.stringify([state, questions]);
  const asks = new Map(); // key -> { state, questions, now }
  const standIn = (ask) => ({ enabled: true, model: jev.model, usage: jev.usage, status: jev.status, blocked: () => null, ask });
  await replay({
    config, bars, news, everyMinutes,
    jev: standIn(async (state, questions, now) => {
      asks.set(key(state, questions), { state, questions, now });
      return Object.fromEntries(Object.keys(questions).map((id) => [id, 0.5]));
    }),
  });
  const answers = new Map();
  const queue = [...asks];
  const total = queue.length;
  let failed = 0;
  let inARow = 0;
  await Promise.all(Array.from({ length: atOnce }, async () => {
    while (queue.length && inARow < 20) {
      const [k, a] = queue.pop();
      try { answers.set(k, await jev.ask(a.state, a.questions, a.now)); inARow = 0; } catch { failed++; inARow++; }
      onProgress?.((answers.size + failed) / total);
    }
  }));
  if (inARow >= 20) throw new Error(`Stopped, Jev keeps failing. ${jev.status.lastError}`);
  return {
    asked: total, failed,
    jev: standIn(async (state, questions) => {
      const found = answers.get(key(state, questions));
      if (!found) throw new Error('Jev did not answer this one');
      return found;
    }),
  };
}

export function report(engine) {
  const pc = (x) => `${x >= 0 ? '+' : ''}${x.toFixed(2)}%`;
  const r = engine.returns();
  const names = { jev: 'Jev', rules: 'Same rules, no Jev', hold: 'Buy and hold' };
  const lines = [['Account', 'Result', 'Trades', 'Won', 'Fees', 'Spread+slip']];
  for (const [key, name] of Object.entries(names)) {
    if (key === 'jev' && !engine.jev.enabled) continue;
    const a = engine.accounts[key];
    const won = a.trades.filter((t) => t.pnl > 0).length;
    lines.push([name, pc(r[key]), a.trades.length, a.trades.length ? `${Math.round((won / a.trades.length) * 100)}%` : '-', `$${a.feesPaid.toFixed(2)}`, `$${a.costsPaid.toFixed(2)}`]);
  }
  const widths = lines[0].map((_, i) => Math.max(...lines.map((l) => String(l[i]).length)));
  const table = lines.map((l) => l.map((c, i) => (i ? String(c).padStart(widths[i]) : String(c).padEnd(widths[i]))).join('  ')).join('\n');
  const forecast = (key) => {
    const f = engine.scores[key].summary();
    if (!f.n) return `${names[key]}: no forecasts checked`;
    return `${names[key]}: ${(f.hitRate * 100).toFixed(1)}% right over ${f.n} forecasts (likely range ${(f.low * 100).toFixed(0)}-${(f.high * 100).toFixed(0)}%, a coin flip is 50%)`;
  };
  const v = engine.verdict();
  return [table, '', ...(engine.jev.enabled ? [forecast('jev')] : []), forecast('rules'), '', `${v.title}. ${v.detail}`].join('\n');
}

async function main() {
  const { values } = parseArgs({ options: {
    days: { type: 'string', default: '5' }, symbols: { type: 'string' }, every: { type: 'string', default: '5' }, 'no-jev': { type: 'boolean' },
  } });
  if (values.symbols) process.env.SYMBOLS = values.symbols;
  const config = loadConfig();
  const alpaca = new Alpaca(config.alpaca);
  if (!alpaca.hasKeys) config.symbols = config.symbols.filter(isCrypto);
  if (!config.symbols.length) throw new Error('US stocks need Alpaca paper keys. See .env.example.');
  const days = Number(values.days);
  const every = Number(values.every);
  if (!(days > 0) || !(every >= 1)) throw new Error('--days and --every must be positive numbers');
  const jev = new Jev({ ...config.jev, apiKey: values['no-jev'] ? '' : config.jev.apiKey });

  const end = Date.now() - 16 * MIN; // older than 15 minutes is allowed on every Alpaca plan
  const start = end - days * 24 * 60 * MIN;
  console.log(`Loading ${days} days of ${config.symbols.join(', ')}...`);
  const bars = await alpaca.bars(config.symbols, start, end);
  const total = [...bars.values()].reduce((s, l) => s + l.length, 0);
  console.log(`${total.toLocaleString('en-US')} one-minute bars. ${jev.enabled ? `Up to ${Math.ceil(total / every).toLocaleString('en-US')} Jev requests.` : 'Jev is off.'}`);
  const show = (p) => process.stdout.isTTY && process.stdout.write(`\r${Math.round(p * 100)}%`);
  const ahead = jev.enabled ? await askAhead({ config, jev, bars, everyMinutes: every, onProgress: show }) : null;
  const engine = await replay({ config, jev: ahead?.jev ?? jev, bars, everyMinutes: every });
  if (process.stdout.isTTY) process.stdout.write('\r');
  console.log(`\n${report(engine)}`);
  if (jev.enabled) console.log(`\n${jev.usage.totalCalls} Jev requests, ${jev.usage.totalTokens.toLocaleString('en-US')} tokens, about $${((jev.usage.totalTokens / 1e6) * JEV_DOLLARS_PER_MILLION_TOKENS).toFixed(3)}.${ahead.failed ? ` ${ahead.failed} failed and led to no trade.` : ''}`);
  mkdirSync(config.dataDir, { recursive: true });
  const file = join(config.dataDir, `replay-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify(engine.save()));
  console.log(`Every trade is in ${file}`);
}

if (import.meta.main ?? process.argv[1]?.endsWith('replay.js')) await main();
