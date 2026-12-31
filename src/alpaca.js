// Read-only market data from Alpaca. There is deliberately no order function in this file or anywhere else.
import { isCrypto } from './config.js';

export class AlpacaError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export class Alpaca {
  constructor({ keyId, secret, dataUrl, paperUrl, stockFeed }, fetchFn = fetch) {
    Object.assign(this, { keyId, secret, dataUrl, paperUrl, stockFeed, fetchFn });
  }

  get hasKeys() { return Boolean(this.keyId && this.secret); }

  async get(base, path, params = {}) {
    const url = new URL(path, base);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, v);
    const headers = this.hasKeys ? { 'APCA-API-KEY-ID': this.keyId, 'APCA-API-SECRET-KEY': this.secret } : {};
    const res = await this.fetchFn(url, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200);
      throw new AlpacaError(`Alpaca ${url.pathname} answered ${res.status}: ${body}`, res.status);
    }
    return res.json();
  }

  /** Latest quote per symbol: Map(symbol -> { bid, ask, mid, last, t, prevClose }). */
  async quotes(symbols) {
    const out = new Map();
    const read = (snaps) => {
      for (const [symbol, s] of Object.entries(snaps ?? {})) {
        const q = toQuote(s);
        if (q) out.set(symbol, q);
      }
    };
    const crypto = symbols.filter(isCrypto);
    const stocks = symbols.filter((s) => !isCrypto(s));
    await Promise.all([
      crypto.length && this.get(this.dataUrl, '/v1beta3/crypto/us/snapshots', { symbols: crypto.join(',') })
        .then((r) => read(r.snapshots)),
      stocks.length && this.get(this.dataUrl, '/v2/stocks/snapshots', { symbols: stocks.join(','), feed: this.stockFeed })
        .then(read),
    ]);
    return out;
  }

  /** One-minute bars, oldest first: Map(symbol -> [{ t, o, h, l, c, v }]). `t` is the bar's start in ms. */
  async bars(symbols, startMs, endMs) {
    const out = new Map(symbols.map((s) => [s, []]));
    const page = async (path, list, extra) => {
      let token;
      do {
        const r = await this.get(this.dataUrl, path, {
          symbols: list.join(','), timeframe: '1Min', limit: 10_000, sort: 'asc',
          start: new Date(startMs).toISOString(), end: endMs ? new Date(endMs).toISOString() : undefined,
          page_token: token, ...extra,
        });
        for (const [symbol, bars] of Object.entries(r.bars ?? {})) {
          for (const b of bars) out.get(symbol)?.push({ t: Date.parse(b.t), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
        }
        token = r.next_page_token;
      } while (token);
    };
    const crypto = symbols.filter(isCrypto);
    const stocks = symbols.filter((s) => !isCrypto(s));
    await Promise.all([
      crypto.length && page('/v1beta3/crypto/us/bars', crypto),
      stocks.length && page('/v2/stocks/bars', stocks, { feed: this.stockFeed, adjustment: 'split' }),
    ]);
    return out;
  }

  /** Recent headlines for stocks, newest first. */
  async news(symbols, startMs) {
    const r = await this.get(this.dataUrl, '/v1beta1/news', {
      symbols: symbols.join(','), start: new Date(startMs).toISOString(), limit: 50, sort: 'desc',
    });
    return (r.news ?? []).map((n) => ({
      id: n.id, t: Date.parse(n.created_at), headline: n.headline, summary: n.summary ?? '', symbols: n.symbols ?? [],
    }));
  }

  /** Is the US stock market open? Knows about holidays and half days. */
  async clock() {
    const r = await this.get(this.paperUrl, '/v2/clock');
    return { open: r.is_open, nextOpen: Date.parse(r.next_open), nextClose: Date.parse(r.next_close) };
  }
}

const BELIEVABLE_SPREAD = 0.01;

/**
 * The free stock feed sees one exchange, so its quote can be one-sided, crossed or absurdly wide.
 * A bad bid would set off stops that never happened, so fall back to the last real trade, plus or minus 0.1%.
 */
export function toQuote(s) {
  const { bp: bid, ap: ask, t } = s?.latestQuote ?? {};
  const { p: last, t: lastT } = s?.latestTrade ?? {};
  const prevClose = s?.prevDailyBar?.c ?? null;
  if (bid > 0 && ask >= bid && (ask - bid) / bid <= BELIEVABLE_SPREAD) {
    return { bid, ask, mid: (bid + ask) / 2, last: last ?? null, t: Date.parse(t), prevClose };
  }
  if (last > 0) return { bid: last * 0.999, ask: last * 1.001, mid: last, last, t: Date.parse(lastT), prevClose };
  return null;
}
