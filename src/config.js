// Every setting lives here. Values come from the environment, see .env.example.

const num = (name, fallback) => {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number, got "${raw}"`);
  return value;
};
const text = (name, fallback = '') => process.env[name]?.trim() || fallback;

export const isCrypto = (symbol) => symbol.includes('/');

export const REAL_DATA_URL = 'https://data.alpaca.markets';

export function loadConfig() {
  const symbols = [...new Set(
    text('SYMBOLS', 'SPY,QQQ,NVDA,TSLA,AAPL,AMD,BTC/USD,ETH/USD')
      .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
  )];
  if (!symbols.length) throw new Error('SYMBOLS is empty');
  return {
    symbols,
    startCash: num('START_CASH', 10_000),
    horizonMinutes: num('HORIZON_MINUTES', 15),
    pollSeconds: num('POLL_SECONDS', 10),
    decideSeconds: num('DECIDE_SECONDS', 60),
    port: num('PORT', 8787),
    host: text('HOST', '127.0.0.1'),
    dataDir: text('DATA_DIR', 'data'),
    alpaca: {
      keyId: text('ALPACA_KEY_ID'),
      secret: text('ALPACA_SECRET_KEY'),
      dataUrl: text('ALPACA_DATA_URL', REAL_DATA_URL),
      // Only the paper host is ever used, and only to ask whether the market is open.
      paperUrl: text('ALPACA_PAPER_URL', 'https://paper-api.alpaca.markets'),
      stockFeed: text('STOCK_FEED', 'iex'),
    },
    jev: {
      apiKey: text('TYPESAFE_API_KEY'),
      baseUrl: text('TYPESAFE_BASE_URL'),
      // A fixed version, because an alias can switch models in the middle of a run.
      model: text('TYPESAFE_DEFAULT_MODEL', 'jev-1.16.0'),
      maxCallsPerDay: num('JEV_MAX_CALLS_PER_DAY', 8000),
    },
    trading: TRADING,
  };
}

// Standard price from docs.typesafe.ai/models, used only to show an estimate. Output is free.
export const JEV_DOLLARS_PER_MILLION_TOKENS = 0.042;

export const TRADING = {
  // What it costs to trade. These are what make or break day trading, so they are charged on every fill.
  cryptoFeeBps: 25, // Alpaca's entry-level crypto taker fee, per side
  stockFeeBps: 0, // commission-free, the spread is still paid
  slippageBps: 2, // per side, on top of crossing the spread
  maxSpreadBps: 40, // do not open a trade when the quote is wider than this

  // How much is at risk.
  riskPerTrade: 0.005, // lose about 0.5% of the account if the stop is hit
  maxPositionShare: 0.25, // never more than 25% of the account in one symbol
  maxOpenPositions: 3,
  dailyLossLimit: 0.02, // down 2% on the day: close everything, stop until tomorrow

  // Exits that run in code, whether or not Jev answers.
  minStopPct: 0.4,
  stopInSwings: 2, // stop distance, in typical 5-minute swings
  targetInStops: 2, // take profit at twice the stop distance
  cooldownMinutes: 15, // wait before re-entering the same symbol
  flattenMinutesBeforeClose: 5, // stocks are never held overnight
  noEntryMinutesBeforeClose: 30,
  orderExpiresSeconds: 120,
  staleQuoteSeconds: 120,
};
