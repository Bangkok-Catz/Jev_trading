// Tests the setup one connection at a time and says what is missing. Sends one small question to Jev.
import { Alpaca } from './alpaca.js';
import { isCrypto, loadConfig } from './config.js';
import { Jev } from './jev.js';
import { noul } from '@typesafe-ai/sdk';

const config = loadConfig();
const alpaca = new Alpaca(config.alpaca);
const jev = new Jev(config.jev);
let failed = false;

async function step(name, fn) {
  try { console.log(`ok    ${name}: ${await fn()}`); } catch (err) {
    failed = true;
    console.log(`FAIL  ${name}: ${err.cause?.message ?? err.message}`);
  }
}
const priceLine = (quotes, now) => [...quotes].map(([s, q]) => `${s} ${q.mid.toFixed(2)} (${Math.max(0, Math.round((now - q.t) / 1000))}s old)`).join(', ');

await step('Crypto prices', async () => {
  const list = config.symbols.filter(isCrypto);
  const quotes = await alpaca.quotes(list.length ? list : ['BTC/USD']);
  if (!quotes.size) throw new Error('no prices came back');
  return priceLine(quotes, Date.now());
});
if (alpaca.hasKeys) {
  await step('Stock market hours', async () => { const c = await alpaca.clock(); return c.open ? 'open now' : `closed, opens ${new Date(c.nextOpen).toLocaleString()}`; });
  await step('Stock prices', async () => {
    const list = config.symbols.filter((s) => !isCrypto(s));
    const quotes = await alpaca.quotes(list.length ? list : ['SPY']);
    if (!quotes.size) throw new Error('no prices came back');
    return priceLine(quotes, Date.now());
  });
} else console.log('skip  US stocks: ALPACA_KEY_ID and ALPACA_SECRET_KEY are not set');
if (jev.enabled) {
  await step('Jev', async () => {
    const a = await jev.ask({ candles: 'up, up, up, up, up' }, { climbing: noul('Do `candles` show a steady climb?') }, Date.now());
    return `answered ${a.climbing.toFixed(2)} in ${jev.status.latencyMs} ms (${jev.status.servedBy})`;
  });
} else console.log('skip  Jev: TYPESAFE_API_KEY is not set');
process.exitCode = failed ? 1 : 0;
