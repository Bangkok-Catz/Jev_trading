// Turn finished runs into a small folder of plain files that any web host can serve, so they can be read on a phone.
//   npm run online -- --live data/state.json --replay data/replay-....json
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Alpaca } from './alpaca.js';
import { loadConfig, REAL_DATA_URL } from './config.js';
import { Engine } from './engine.js';
import { Jev } from './jev.js';
import { view } from './server.js';

const MIN = 60_000;
const nameOf = (kind, from, to) => (kind === 'live' ? 'Live run' : `${Math.max(1, Math.round((to - from) / (24 * 60 * MIN)))}-day test`);

/** When the run last did anything. The chart only gets a point a minute, so it can stop a little earlier. */
const endOf = (state) => Math.max(state.curve.at(-1)[0], ...Object.values(state.reads).map((r) => r.t));

/** What the dashboard shows for a run that is over. `bars` are the prices just before it ended. */
export function savedView(state, { kind, config, bars = new Map() }) {
  const symbols = Object.keys(state.reads);
  const from = state.startedAt;
  const to = endOf(state);
  const jevOn = state.jevUsage.totalCalls > 0;
  config = { ...config, symbols, startCash: state.accounts.jev.startCash, horizonMinutes: state.scores.jev.horizonMinutes };
  const jev = new Jev({ apiKey: '', model: config.jev.model });
  jev.enabled = jevOn; // it was on during the run, and nothing here can call it
  const engine = new Engine({ config, jev, session: () => ({ open: false, minutesToClose: null }), saved: structuredClone(state) });
  // End the chart on the closing values, so it agrees with the totals beside it.
  const r = engine.returns();
  if (to > engine.curve.at(-1)[0]) engine.curve.push([to, r.jev, r.rules, r.hold]);
  for (const [symbol, list] of bars) {
    engine.addBars(symbol, list);
    const last = list.at(-1);
    if (last) engine.quotes.set(symbol, { bid: last.c, ask: last.c, mid: last.c, t: last.t, prevClose: null });
  }
  const shown = view({ engine, config, health: { pricesAt: to, errors: {} }, notices: [], clock: () => ({ open: false }), simulated: config.alpaca.dataUrl !== REAL_DATA_URL });
  return { ...shown, now: to, saved: { kind, from, to } };
}

/** The same dashboard page, told to read saved files instead of asking a running bot. */
export function savedPage(html, runs) {
  const marker = 'const RUNS = null;';
  if (html.split(marker).length !== 2) throw new Error('public/index.html has no single place to list the saved runs');
  return html.replace(marker, () => `const RUNS = ${JSON.stringify(runs)};`);
}

async function main() {
  const { values } = parseArgs({ options: { live: { type: 'string' }, replay: { type: 'string' }, out: { type: 'string' } } });
  const config = loadConfig();
  const newestReplay = () => {
    try {
      const file = readdirSync(config.dataDir).filter((f) => /^replay-.*\.json$/.test(f)).sort().at(-1);
      return file && join(config.dataDir, file);
    } catch { return undefined; }
  };
  const files = { replay: values.replay ?? newestReplay(), live: values.live };
  const alpaca = new Alpaca(config.alpaca);
  const out = values.out ?? join(config.dataDir, 'online');
  mkdirSync(join(out, 'runs'), { recursive: true });
  const runs = [];
  for (const [kind, file] of Object.entries(files)) {
    if (!file) continue;
    const state = JSON.parse(readFileSync(file, 'utf8'));
    const to = endOf(state);
    let bars;
    try { bars = await alpaca.bars(Object.keys(state.reads), to - 121 * MIN, to - MIN); } catch (err) { console.error(`No closing prices for ${file}: ${err.message}`); }
    writeFileSync(join(out, 'runs', `${kind}.json`), JSON.stringify(savedView(state, { kind, config, bars })));
    runs.push({ name: nameOf(kind, state.startedAt, to), file: `runs/${kind}.json` });
  }
  if (!runs.length) throw new Error('Nothing to show. Name a saved run with --live or --replay.');
  writeFileSync(join(out, 'index.html'), savedPage(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), runs));
  console.log(`Wrote ${runs.map((r) => r.file).join(', ')} and index.html to ${out}`);
}

if (import.meta.main ?? process.argv[1]?.endsWith('online.js')) await main();
