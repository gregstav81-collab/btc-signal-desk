# BTC Signal Desk

Live BTC buy/sell signal page. Open it here: https://gregstav81-collab.github.io/btc-signal-desk/

It combines five factors into one score from −100 to +100:

- **Stochastics**: Stoch 14·3·3 and StochRSI 14·14·3·3 crosses in oversold/overbought zones
- **POC / value area**: volume profile point of control, plus value-area high/low reclaims and rejections
- **DXY**: synthetic dollar index (ICE weights, Kraken FX). Dollar up = bearish BTC. The weight is scaled by the live BTC–DXY correlation.
- **Sessions**:
  - London open (08:00–10:00 UK) is treated as a fakeout zone, with Asia-range sweep + reclaim setups.
  - NY open (09:30–11:30 ET) adds a pump bias. A "measured edge" mode replaces that assumption with recent data.
- **Liquidation heat map**: modelled 10/25/50/100× liquidation levels, plus real OKX liquidation prints

## Data sources

All data comes from public endpoints, fetched directly in the browser: Binance spot, Kraken FX, OKX perps and liquidations, and Binance futures open interest when reachable.

Everything is in a single file, `index.html`, with no build step.

Signals are rules-based estimates, not financial advice. The heat map is a model, not exchange order data.
