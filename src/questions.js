// The part to read and edit: what Jev is shown, what it is asked, and what the code does with the answers.
// Jev makes the judgments. The table in decide() makes the trade.
import { noul } from '@typesafe-ai/sdk';

export const YES = 0.7; // at or above: yes
export const NO = 0.3; // at or below: no. In between, the question is not settled.

const signed = (x) => (Math.abs(x) < 0.005 ? 'unchanged' : `${x > 0 ? 'up' : 'down'} ${Math.abs(x).toFixed(2)}%`);
const side = (x) => (Math.abs(x) < 0.02 ? 'right at it' : `${Math.abs(x).toFixed(2)}% ${x > 0 ? 'above' : 'below'} it`);
const place = (x) => (x >= 0.8 ? 'near the top' : x >= 0.6 ? 'in the upper part' : x > 0.4 ? 'around the middle' : x > 0.2 ? 'in the lower part' : 'near the bottom');
const volume = (x) => (x >= 2 ? 'much busier than usual' : x >= 1.3 ? 'busier than usual' : x > 0.7 ? 'about normal' : 'quieter than usual');

/** What Jev sees. No dates and no raw prices, so a replay cannot be answered from memory of a past day. */
export function buildState(symbol, kind, f, news, now) {
  const base = f.candles[0].o;
  const rel = (p) => Number((((p - base) / base) * 100).toFixed(2));
  const state = {
    symbol,
    kind,
    candles: {
      note: 'Five-minute candles, oldest first, latest last. Prices are percent change from the start of the first candle.',
      list: f.candles.map((c) => ({ open: rel(c.o), high: rel(c.h), low: rel(c.l), close: rel(c.c) })),
    },
    facts: {
      last_5_minutes: signed(f.change5),
      last_15_minutes: signed(f.change15),
      last_hour: signed(f.change60),
      price_against_average_paid: side(f.fromAverage),
      place_in_recent_range: place(f.rangePosition),
      trading_activity: volume(f.relativeVolume),
      typical_five_minute_swing: `${f.swing.toFixed(2)}%`,
    },
  };
  if (news.length) {
    state.news = news.map((n) => ({
      minutes_ago: Math.max(0, Math.round((now - n.t) / 60_000)),
      headline: n.headline,
      summary: n.summary.slice(0, 400),
    }));
  }
  return state;
}

export function buildQuestions(symbol, horizonMinutes, hasNews) {
  const q = {
    climbing: noul('Do `candles` show a steady climb over the last hour?', {
      true: 'Closes keep moving higher and the dips along the way are small',
      false: 'Closes drift down, or end up about where they began',
    }),
    choppy: noul('Is the price in `candles` swinging up and down without getting anywhere?', {
      true: 'Up moves are quickly undone by down moves of similar size',
      false: 'The price is making progress in one direction',
    }),
    stretched: noul('Has the price just jumped sharply in the latest one or two candles?', {
      true: 'The latest candles are far larger than the ones before and ran straight up',
      false: 'The latest candles are about the same size as the ones before',
    }),
    fading: noul('Is the buying in `candles` running out of strength?', {
      true: 'Recent candles make smaller gains, or close well below their highs',
      false: 'Recent candles close near their highs',
    }),
    higher: noul(`Will ${symbol} trade higher ${horizonMinutes} minutes from now than it does now?`),
  };
  if (hasNews) {
    q.good_news = noul(`Does \`news\` report an event that makes ${symbol} worth more than it was yesterday?`, {
      true: 'For example earnings above expectations, a large new contract, or a takeover offer',
      false: 'Routine coverage, price commentary, or a story mainly about another company',
    });
    q.bad_news = noul(`Does \`news\` report an event that makes ${symbol} worth less than it was yesterday?`, {
      true: 'For example earnings below expectations, a lawsuit, a recall, or a lost customer',
      false: 'Routine coverage, price commentary, or a story mainly about another company',
    });
  }
  return q;
}

/**
 * The truth table. `a` maps question id to a probability. First matching row wins.
 * Returns { action: 'buy' | 'sell' | 'hold', reason }.
 */
export function decide(a, holding) {
  const goodNews = a.good_news ?? 0;
  const badNews = a.bad_news ?? 0;
  if (holding) {
    if (badNews >= YES) return { action: 'sell', reason: 'Bad news' };
    if (a.climbing <= NO && a.higher < 0.5) return { action: 'sell', reason: 'The climb is over' };
    if (a.fading >= YES && a.climbing < YES) return { action: 'sell', reason: 'Buying is fading' };
    return { action: 'hold', reason: 'Nothing says get out' };
  }
  if (badNews >= YES) return { action: 'hold', reason: 'Bad news, staying out' };
  if (a.stretched >= YES) return { action: 'hold', reason: 'Just jumped, too late to chase' };
  if (goodNews >= YES && a.higher >= 0.5) return { action: 'buy', reason: 'Good news' };
  if (a.choppy >= YES) return { action: 'hold', reason: 'Going sideways' };
  if (a.fading >= YES) return { action: 'hold', reason: 'Buying is fading' };
  if (a.climbing >= YES && a.higher >= 0.5) return { action: 'buy', reason: 'Steady climb' };
  return { action: 'hold', reason: 'Nothing clear' };
}
