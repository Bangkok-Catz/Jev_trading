// One engine for live trading and for replays, so a replay tests exactly the code that runs live.
import { isCrypto } from './config.js';
import { features } from './features.js';
import { PaperAccount } from './paper.js';
import { buildQuestions, buildState, decide } from './questions.js';
import { ruleAnswers } from './rules.js';
import { Scorecard, verdict } from './scorecard.js';

const MIN = 60_000;
const KEEP_BARS = 400;
const NEWS_WINDOW = 12 * 60 * MIN;

const etDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
export const dayKey = (now) => etDay.format(now);
const etClock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Minutes since midnight in New York. */
export const etMinutes = (t) => { const [h, m] = etClock.format(t).split(':').map(Number); return h * 60 + m; };
export const inRegularHours = (t) => { const m = etMinutes(t); return m >= 570 && m < 960; };

export class Engine {
  /** @param session (symbol, now) => { open, minutesToClose } */
  constructor({ config, jev, session, saved }) {
    this.config = config;
    this.jev = jev;
    this.session = session;
    this.bars = new Map(config.symbols.map((s) => [s, []]));
    this.quotes = new Map();
    this.news = new Map(config.symbols.map((s) => [s, []]));
    this.reads = saved?.reads ?? {}; // symbol -> latest view, for the dashboard
    this.startedAt = saved?.startedAt ?? null;
    this.curve = saved?.curve ?? []; // [t, jev%, rules%, hold%]
    const account = (name) => new PaperAccount(name, config.startCash, config.trading, saved?.accounts?.[name]);
    this.accounts = { jev: account('jev'), rules: account('rules'), hold: account('hold') };
    const card = (name) => new Scorecard(config.horizonMinutes, saved?.scores?.[name]);
    this.scores = { jev: card('jev'), rules: card('rules') };
    this.holdBought = saved?.holdBought ?? [];
    if (saved?.jevUsage) this.jev.usage = saved.jevUsage;
  }

  addBars(symbol, incoming) {
    if (!isCrypto(symbol)) incoming = incoming.filter((b) => inRegularHours(b.t));
    if (!incoming.length) return;
    const byTime = new Map((this.bars.get(symbol) ?? []).map((b) => [b.t, b]));
    for (const b of incoming) byTime.set(b.t, b);
    this.bars.set(symbol, [...byTime.values()].sort((a, b) => a.t - b.t).slice(-KEEP_BARS));
  }

  addNews(items) {
    for (const n of items) {
      for (const s of n.symbols) {
        const list = this.news.get(s);
        if (list && !list.some((x) => x.id === n.id)) list.push(n);
      }
    }
    for (const [s, list] of this.news) this.news.set(s, list.sort((a, b) => b.t - a.t).slice(0, 20));
  }

  /** Bars that belong together. Stocks start over each morning, so an overnight gap is not read as a move. */
  #tape(symbol, now) {
    const bars = this.bars.get(symbol);
    if (isCrypto(symbol)) return bars;
    const today = dayKey(now);
    return bars.filter((b) => dayKey(b.t) === today);
  }

  fresh(q, now) { return q && now - q.t <= this.config.trading.staleQuoteSeconds * 1000; }

  /** Apply new prices to every account. Runs often and never waits for Jev, so stops always work. */
  onQuotes(quotes, now) {
    this.startedAt ??= now;
    const day = dayKey(now);
    for (const a of Object.values(this.accounts)) a.startDay(day);
    for (const [symbol, q] of quotes) {
      this.quotes.set(symbol, q);
      const s = this.session(symbol, now);
      if (!s.open || !this.fresh(q, now)) continue;
      if (!this.holdBought.includes(symbol)) {
        this.holdBought.push(symbol);
        const share = this.config.startCash / this.config.symbols.length;
        this.accounts.hold.order(symbol, 'buy', 'Buy and hold', now - 1, { notional: share / (1 + this.accounts.hold.feeRate(symbol)), patient: true });
      }
      for (const a of Object.values(this.accounts)) a.onQuote(symbol, q, now);
      for (const c of Object.values(this.scores)) c.onQuote(symbol, q, now);
      if (s.minutesToClose !== null && s.minutesToClose <= this.config.trading.flattenMinutesBeforeClose) {
        for (const name of ['jev', 'rules']) this.accounts[name].order(symbol, 'sell', 'End of day', now, { patient: true });
      }
    }
    this.accounts.jev.checkDailyLoss(now);
    this.accounts.rules.checkDailyLoss(now);
    this.#record(now);
  }

  /** Look at every open market once and place orders. They fill on the next quote, not this one. */
  async decide(now) {
    await Promise.all(this.config.symbols.map((symbol) => this.#decideOne(symbol, now)));
  }

  async #decideOne(symbol, now) {
    const q = this.quotes.get(symbol);
    const s = this.session(symbol, now);
    const wait = (why) => { this.reads[symbol] = { t: now, waiting: why }; };
    if (!s.open) return wait('Market closed');
    if (!this.fresh(q, now)) return wait('No fresh price');
    const f = features(this.#tape(symbol, now), q, now);
    if (!f) return wait('Collecting the first 30 minutes of prices');

    const read = { t: now };
    const rules = ruleAnswers(f);
    this.scores.rules.add(symbol, rules.higher, q.mid, now);
    read.rules = { answers: rules, ...this.#act(this.accounts.rules, symbol, rules, f, s, now) };

    const blocked = this.jev.blocked(now, dayKey(now));
    if (blocked) read.jevError = blocked;
    else {
      const news = this.news.get(symbol).filter((n) => n.t <= now && now - n.t <= NEWS_WINDOW).slice(0, 5);
      const kind = isCrypto(symbol) ? 'cryptocurrency' : 'US stock or fund';
      try {
        const answers = await this.jev.ask(
          buildState(symbol, kind, f, news, now),
          buildQuestions(symbol, this.config.horizonMinutes, news.length > 0),
          now,
        );
        this.scores.jev.add(symbol, answers.higher, q.mid, now);
        read.jev = { answers, ...this.#act(this.accounts.jev, symbol, answers, f, s, now) };
      } catch (err) {
        read.jevError = this.jev.status.lastError ?? err.message; // no answer means no trade
      }
    }
    this.reads[symbol] = read;
  }

  #act(account, symbol, answers, f, s, now) {
    const { action, reason } = decide(answers, Boolean(account.positions[symbol]));
    if (action === 'sell') account.order(symbol, 'sell', reason, now);
    if (action === 'buy') {
      const no = account.cannotOpen(symbol, now, f.spreadBps, s.minutesToClose);
      if (no) return { action: 'hold', reason: `${reason}, but: ${no.toLowerCase()}` };
      account.order(symbol, 'buy', reason, now, { stopPct: account.stopPct(symbol, f.swing, f.spreadBps) });
    }
    return { action, reason };
  }

  returns() {
    const r = (a) => (a.equity() / a.startCash - 1) * 100;
    return { jev: r(this.accounts.jev), rules: r(this.accounts.rules), hold: r(this.accounts.hold) };
  }

  #record(now) {
    if (this.curve.length && now - this.curve.at(-1)[0] < MIN) return;
    const r = this.returns();
    this.curve.push([now, r.jev, r.rules, r.hold]);
    // Keep the file small: once long, drop every other point in the older half.
    if (this.curve.length > 4000) {
      const half = 2000;
      this.curve = [...this.curve.slice(0, half).filter((_, i) => i % 2 === 0), ...this.curve.slice(half)];
    }
  }

  verdict() {
    return verdict({
      jevOn: this.jev.enabled, forecast: this.scores.jev.summary(),
      trades: this.accounts.jev.trades.length, returns: this.returns(),
    });
  }

  save() {
    const accounts = Object.fromEntries(Object.entries(this.accounts).map(([k, a]) => [k, { ...a, rules: undefined }]));
    return {
      version: 1, startedAt: this.startedAt, curve: this.curve, accounts, scores: this.scores,
      holdBought: this.holdBought, reads: this.reads, jevUsage: this.jev.usage,
    };
  }
}
