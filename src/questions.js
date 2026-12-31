// The part to read and edit: what Jev is shown, what it is asked, and what the code does with the answers.
// Jev makes the judgments. The table in decide() makes the trade.
import { noul } from '@typesafe-ai/sdk';

export const YES = 0.7; // at or above: yes
export const NO = 0.3; // at or below: no. In between, the question is not settled.

// Jev reads words better than numbers (docs.typesafe.ai/model-jaggedness), so code does the measuring and
// counting and hands over descriptions. Sizes are relative to what is normal for this symbol right now.
const size = (ratio) => (ratio < 0.25 ? null : ratio < 0.9 ? 'small' : ratio < 1.8 ? 'clear' : 'sharp');
function move(change, usual) {
  const word = size(usual > 0 ? Math.abs(change) / usual : 0);
  return word ? `${word} ${change > 0 ? 'rise' : 'fall'}` : 'about unchanged';
}
const side = (x, swing) => (Math.abs(x) < swing * 0.25 ? 'about the same' : `${Math.abs(x) > swing * 2 ? 'well' : 'slightly'} ${x > 0 ? 'above' : 'below'}`);
const place = (x) => (x >= 0.8 ? 'near the top' : x >= 0.6 ? 'in the upper part' : x > 0.4 ? 'around the middle' : x > 0.2 ? 'in the lower part' : 'near the bottom');
const volume = (x) => (x >= 2 ? 'much busier than usual' : x >= 1.3 ? 'busier than usual' : x > 0.7 ? 'about normal' : 'quieter than usual');

/** One five-minute candle in words, for example "clear rise, closed near its high, new high". */
export function describeCandle(c, before, swing) {
  const parts = [move(((c.c - c.o) / c.o) * 100, swing)];
  const at = c.h > c.l ? (c.c - c.l) / (c.h - c.l) : 0.5;
  if (at >= 0.75) parts.push('closed near its high');
  if (at <= 0.25) parts.push('closed near its low');
  if (before.length) {
    if (before.every((b) => c.h > b.h)) parts.push('new high');
    if (before.every((b) => c.l < b.l)) parts.push('new low');
  }
  return parts.join(', ');
}

/** What Jev sees. No dates and no raw prices, so a replay cannot be answered from memory of a past day. */
export function buildState(symbol, kind, f, news, now) {
  const usual = (minutes) => f.swing * Math.sqrt(minutes / 5);
  const list = f.candles.map((c, i) => describeCandle(c, f.candles.slice(0, i), f.swing));
  const count = (word) => `${list.filter((d) => d.includes(word)).length} of ${list.length}`;
  const state = {
    symbol,
    kind,
    candles: {
      note: 'Each entry describes five minutes of trading. Oldest first, latest last.',
      list,
    },
    summary: {
      candles_that_rose: count('rise'),
      candles_that_fell: count('fall'),
      last_5_minutes: move(f.change5, usual(5)),
      last_15_minutes: move(f.change15, usual(15)),
      last_hour: move(f.change60, usual(60)),
      price_against_recent_average: side(f.fromAverage, f.swing),
      place_in_recent_range: place(f.rangePosition),
      trading_activity: volume(f.relativeVolume),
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
    q.good_news = noul(`Does \`news\` report a specific event that is good for ${symbol}?`, {
      true: 'For example earnings above expectations, a large new contract, or a takeover offer',
      false: 'Routine coverage, price commentary, or a story mainly about another company',
    });
    q.bad_news = noul(`Does \`news\` report a specific event that is bad for ${symbol}?`, {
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
