# Jev paper trading

Day trades US stocks and crypto on **real live prices** with **fake money**, to find out whether
[Jev](https://typesafe.ai) (TypeSafe AI's fast decision model) is any good at it.

It cannot place a real order. There is no code for it.

## Start

You need [Node.js](https://nodejs.org) 22.9 or newer.

```sh
npm install
cp .env.example .env    # then add your keys
npm run check           # tests each connection
npm start               # dashboard at http://localhost:8787
```

| Key | What it adds | Cost |
|---|---|---|
| none | Live BTC and ETH, traded by the two comparison accounts | Free |
| `TYPESAFE_API_KEY` | Jev's own account | Paid per use, at most about $0.30 a day at the default limit |
| `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY` | US stocks and headlines. Use **paper** keys | Free |

The bot only trades while it is running. Stopping and starting it carries on the same run.
`npm run reset` starts over and keeps the old run in `data/`.

## How you know if it works

Three accounts start with the same fake money and see the same prices:

- **Jev**: Jev judges the chart and the news, code makes the trade.
- **Same rules, no Jev**: the same trading rules, with simple arithmetic in place of Jev.
- **Buy and hold**: buys once and does nothing.

Jev is only worth using if it beats both, after costs. The dashboard says "Too early to tell" until 100 forecasts
have been checked and 30 trades closed. It also checks each up-or-down forecast against what the price really did.

## Test on past days

```sh
npm run replay -- --days 5 --symbols BTC/USD,ETH/USD
npm run replay -- --days 20 --symbols SPY,NVDA --every 5
npm run replay -- --days 5 --no-jev    # free, no Jev requests
```

A replay runs the live code over past one-minute prices. Seven days of two symbols costs about $0.14 in Jev requests. It assumes a spread, because past bars do not include one,
and it does not include past news. Treat it as a first filter. The live run is the real test.

## Read finished runs online

```bash
npm run online -- --live data/state.json    # adds the newest replay by itself
```

This writes the dashboard and its numbers to `data/online` as plain files that any web host can serve. They contain no keys. It is a copy of finished runs: it does not trade and does not update by itself.

## How a trade happens

Once a minute, for each symbol, Jev gets the last hour of candles plus recent headlines and answers small yes-or-no questions:
is it climbing, going sideways, did it just jump, is the buying fading, is the news good or bad. A fixed table
turns the answers into buy, sell or hold. The questions, the thresholds and the table are all in
[`src/questions.js`](src/questions.js).

These limits run in code, even when Jev does not answer. They are set in [`src/config.js`](src/config.js):

- About 0.5% of the account at risk per trade, at most 25% in one symbol, at most three positions.
- A stop on every position, and a target at twice the stop distance.
- Down 2% on the day: everything is sold and trading stops until tomorrow.
- Stocks are sold five minutes before the close.

Every fill pays the spread, 0.02% slippage and, for crypto, a 0.25% fee per side.

### First results: crypto

Seven days of real BTC and ETH prices, replayed on December 31, 2026 with `jev-1.16.0`:

| Account | Result | Trades | Costs paid | Forecasts right |
|---|---|---|---|---|
| Jev | -11.74% | 94 | $1,281 | 46.9% of 1,340 |
| Same rules, no Jev | -12.49% | 109 | $1,489 | 46.9% of 1,340 |
| Buy and hold | +7.79% | 0 | $29 | |

Jev's forecasts were no better than a coin flip, and costs were larger than the loss. A crypto round trip costs about 0.55% here,
and most 15-minute moves are smaller than that. US stocks have no commission and come with news for Jev to read, so they
are the fairer test. They have not been tested yet.

## What paper trading leaves out

- Orders here always fill in full. Real ones can miss or move the price.
- The free Alpaca stock feed covers one exchange (IEX), so prices can differ slightly from the full market.
- It buys only. It does not short.
- A good result is a reason to keep testing, not proof of future profit. This is not financial advice.

## Working on it

`npm test` runs everything against local stand-ins, with no keys or network.

| File | Job |
|---|---|
| `src/questions.js` | What Jev sees and is asked, and the decision table |
| `src/online.js` | Writes finished runs as files for a web host |
| `src/engine.js` | One loop, shared by live trading and replays |
| `src/paper.js` | Fake-money account: fills, costs, stops, limits |
| `src/scorecard.js` | Checks forecasts, writes the verdict |
| `src/rules.js` | The no-Jev comparison |
| `src/alpaca.js` | Prices, news and market hours (read only) |
