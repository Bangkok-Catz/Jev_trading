// A read-only dashboard. There is nothing here to change or trade, and no key is ever sent to the browser.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isCrypto, JEV_DOLLARS_PER_MILLION_TOKENS } from './config.js';

const page = readFileSync(new URL('../public/index.html', import.meta.url));

export function serve(ctx) {
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0];
    const send = (status, type, body) => {
      res.writeHead(status, {
        'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:",
      });
      res.end(body);
    };
    if (req.method !== 'GET') return send(405, 'text/plain', 'Read only');
    if (path === '/') return send(200, 'text/html; charset=utf-8', page);
    if (path === '/api/state') return send(200, 'application/json', JSON.stringify(view(ctx)));
    return send(404, 'text/plain', 'Not found');
  });
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${ctx.config.port} is taken. Set PORT to another number.` : err.message);
    process.exit(1);
  });
  server.listen(ctx.config.port, ctx.config.host);
  return server;
}

export function view({ engine, config, health, notices, clock, simulated }) {
  const now = Date.now();
  const thin = (list, max) => {
    const step = Math.ceil(list.length / max);
    return step <= 1 ? list : list.filter((_, i) => i % step === 0 || i === list.length - 1);
  };
  const c = clock();
  return {
    now, simulated, notices, startedAt: engine.startedAt, pricesAt: health.pricesAt,
    errors: Object.entries(health.errors).map(([part, message]) => ({ part, message })),
    stockMarket: config.symbols.every(isCrypto) ? null : { open: c.open, nextOpen: c.nextOpen, nextClose: c.nextClose },
    horizonMinutes: config.horizonMinutes, decideSeconds: config.decideSeconds,
    verdict: engine.verdict(),
    symbols: config.symbols.map((symbol) => {
      const q = engine.quotes.get(symbol);
      return {
        symbol, crypto: isCrypto(symbol),
        price: q?.mid ?? null, change: q?.prevClose ? (q.mid / q.prevClose - 1) * 100 : null,
        spreadBps: q ? ((q.ask - q.bid) / q.mid) * 10_000 : null,
        spark: thin(engine.bars.get(symbol).slice(-120).map((b) => b.c), 60),
        read: engine.reads[symbol] ?? null,
      };
    }),
    accounts: Object.fromEntries(Object.entries(engine.accounts).map(([name, a]) => [name, {
      equity: a.equity(), startCash: a.startCash, cash: a.cash, fees: a.feesPaid, costs: a.costsPaid,
      halted: a.day.halted, tradeCount: a.trades.length, wins: a.trades.filter((t) => t.pnl > 0).length,
      positions: Object.entries(a.positions).map(([symbol, p]) => ({
        symbol, qty: p.qty, entry: p.entry, mark: p.mark, stop: p.stop, target: p.target, openedAt: p.openedAt,
        reason: p.reason, pnl: p.qty * p.mark - p.cost, pnlPct: ((p.qty * p.mark) / p.cost - 1) * 100,
      })),
      trades: a.trades.slice(-25).reverse(),
    }])),
    forecasts: { jev: engine.scores.jev.summary(), rules: engine.scores.rules.summary() },
    jev: {
      on: engine.jev.enabled, model: engine.jev.status.servedBy ?? engine.jev.model, latencyMs: engine.jev.status.latencyMs,
      error: engine.jev.enabled ? engine.jev.status.lastError : null,
      callsToday: engine.jev.usage.calls, totalCalls: engine.jev.usage.totalCalls, totalTokens: engine.jev.usage.totalTokens,
      dollars: (engine.jev.usage.totalTokens / 1e6) * JEV_DOLLARS_PER_MILLION_TOKENS,
    },
    curve: thin(engine.curve, 400),
  };
}
