// Live paper trading: real prices in, fake money out.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Alpaca } from './alpaca.js';
import { isCrypto, loadConfig, REAL_DATA_URL } from './config.js';
import { Engine } from './engine.js';
import { Jev } from './jev.js';
import { serve } from './server.js';
import { archiveState, loadState, saveState } from './store.js';

const MIN = 60_000;
const config = loadConfig();
const alpaca = new Alpaca(config.alpaca);
const jev = new Jev(config.jev);
const notices = [];

if (!alpaca.hasKeys) {
  const stocks = config.symbols.filter((s) => !isCrypto(s));
  config.symbols = config.symbols.filter(isCrypto);
  if (stocks.length) notices.push(`Not watching ${stocks.join(', ')}: US stocks need free Alpaca paper keys.`);
  if (!config.symbols.length) {
    console.error('Every symbol in SYMBOLS is a US stock, and those need ALPACA_KEY_ID and ALPACA_SECRET_KEY. See .env.example.');
    process.exit(1);
  }
}
if (!jev.enabled) notices.push('Jev is off: TYPESAFE_API_KEY is not set.');

// A run is only comparable with itself, so changing the setup, the questions or the limits starts a new one.
const strategy = createHash('sha256').update(JSON.stringify(config.trading));
for (const f of ['questions.js', 'rules.js']) strategy.update(readFileSync(new URL(f, import.meta.url)));
const setup = JSON.stringify([
  config.symbols, config.startCash, config.horizonMinutes, jev.enabled && jev.model, strategy.digest('hex').slice(0, 12),
]);
let saved = loadState(config.dataDir);
if (saved && saved.setup !== setup) {
  console.log(`Settings changed, starting a new run. The old one is kept in ${archiveState(config.dataDir)}`);
  saved = null;
}

const stocks = config.symbols.filter((s) => !isCrypto(s));
let clock = { open: false, nextClose: 0, nextOpen: null };
const session = (symbol, now) => {
  if (isCrypto(symbol)) return { open: true, minutesToClose: null };
  return { open: clock.open && now < clock.nextClose, minutesToClose: (clock.nextClose - now) / MIN };
};

const engine = new Engine({ config, jev, session, saved });
const health = { pricesAt: null, errors: {} };

/** Run one part of the loop. A failure is shown on the dashboard and tried again next time. */
async function attempt(name, fn) {
  try { await fn(); delete health.errors[name]; } catch (err) {
    const message = err.name === 'TimeoutError' ? 'timed out' : (err.cause?.message ?? err.message);
    if (health.errors[name] !== message) console.error(`${new Date().toISOString()} ${name}: ${message}`);
    health.errors[name] = message;
  }
}

const updateClock = () => attempt('Market hours', async () => { if (stocks.length) clock = await alpaca.clock(); });
const updatePrices = () => attempt('Prices', async () => {
  const quotes = await alpaca.quotes(config.symbols);
  health.pricesAt = Date.now();
  engine.onQuotes(quotes, health.pricesAt);
});
const updateBars = () => attempt('Price history', async () => {
  const now = Date.now();
  const oldest = Math.min(...config.symbols.map((s) => engine.bars.get(s).at(-1)?.t ?? 0));
  const bars = await alpaca.bars(config.symbols, Math.max(oldest, now - 5 * 60 * MIN));
  for (const [s, list] of bars) engine.addBars(s, list);
});
let newsAt = 0;
const updateNews = () => attempt('News', async () => {
  if (!stocks.length || Date.now() - newsAt < 2 * MIN) return;
  engine.addNews(await alpaca.news(stocks, newsAt ? newsAt - 10 * MIN : Date.now() - 12 * 60 * MIN));
  newsAt = Date.now();
});

let stopping = false;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
async function every(ms, fn, offset = 0) {
  while (!stopping) {
    await fn();
    await sleep(ms - ((Date.now() - offset) % ms)); // line up with the clock
  }
}
const save = () => attempt('Saving', () => saveState(config.dataDir, { ...engine.save(), setup }));

await updateClock();
await Promise.all([updatePrices(), updateBars()]);
serve({ engine, config, health, notices, clock: () => clock, simulated: config.alpaca.dataUrl !== REAL_DATA_URL });

for (const n of notices) console.log(n);
console.log(`Watching ${config.symbols.join(', ')} with $${config.startCash} of fake money per account.`);
console.log(`Dashboard: http://localhost:${config.port}`);

every(config.pollSeconds * 1000, updatePrices);
every(MIN, updateClock);
// Five seconds past the minute, so the bar that just finished has been published.
every(config.decideSeconds * 1000, async () => {
  await Promise.all([updateBars(), updateNews()]);
  await attempt('Decisions', () => engine.decide(Date.now()));
  save();
}, 5000);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { stopping = true; save().then(() => process.exit(0)); });
}
