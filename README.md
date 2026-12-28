# BTC Signal Desk

Live BTC buy/sell signal page. Open it here: https://gregstav81-collab.github.io/btc-signal-desk/

It combines six factors into one score from −100 to +100:

- **Trend / momentum**: EMA20 vs EMA50 direction and slope, plus impulse moves of 3+ ATR. In a downtrend, oversold stochastics no longer count as a buy, and overbought no longer counts as a sell in an uptrend.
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

## Phone alerts (page closed, phone locked)

A web page can't run in the background on an iPhone, so alerts come from a small script running on an always-on computer. It loads the same signal engine as the page and pushes to your phone.

**1. Phone setup.** Install the free **ntfy** app from the App Store or Google Play. Tap **+**, pick a hard-to-guess topic name, and subscribe.

**2. Test.** On the page, under Settings, enter the same topic and tap **Send test push**.

**3. Run the script.** You need [Node.js](https://nodejs.org) 18 or newer. These steps are for a Mac, but any always-on machine works:

```bash
curl -O https://raw.githubusercontent.com/gregstav81-collab/btc-signal-desk/main/alerts/btc-alerts.mjs
NTFY_TOPIC=your-topic caffeinate -i node btc-alerts.mjs
```

`caffeinate -i` keeps the Mac awake while the script runs. You get a "BTC Signal Desk alerts are on" push when it starts.

**Auto-start on a Mac.** This installs the script as a background service. It starts at login, restarts itself if it crashes, and stops any copy you started by hand:

```bash
curl -fsSL https://raw.githubusercontent.com/gregstav81-collab/btc-signal-desk/main/alerts/install-mac.sh | NTFY_TOPIC=your-topic bash
```

- Log: `tail -f ~/Library/Logs/btc-signal-desk.log`
- Uninstall: the same command with `| bash -s uninstall`

### What you'll receive

- **BUY/SELL signals** with entry, stop, targets and the top reasons. They're checked on every closed bar. A signal also repeats on a fresh stochastic cross while the score stays past the threshold (trend continuation), at most once per cooldown.
- **Early alerts** (on by default, `EARLY=0` turns them off). The BUY/SELL score confirms moves after they start: on average about 60% of the swing is already done when it fires. These alerts point at prices before they're reached:
  - **Level map** with the London-open heads-up: yesterday's VAL/VAH/POC, high and low, the Asia high/low, and the nearest liquidation clusters above and below.
  - **Near-level alert** when price comes within 0.3% of one of those levels (`LEVEL_PCT`). It includes a bounce zone, an invalidation price one ATR past the level, and a warning if the bounce would be against the trend.
  - **Liquidation flush** the moment $0.8M or more of longs (or shorts) are liquidated on OKX within an hour, with at least half of it in the last 15 minutes (`LIQ_USD`).
  - Every early alert is paper-logged to `~/.btc-signal-desk/paper-trades.csv`, with entry, 1h and 4h result, and best/worst move. A 7-day summary comes with the London heads-up.
- **Big-move alerts** when BTC moves ±1.5% in 15 minutes or ±2.5% in 1 hour, whatever the score says.
- **London open and NY open heads-ups**, 5 minutes before each open (weekdays).

### Options

| Variable | What it does | Example |
|---|---|---|
| `TFS` | Timeframes to watch | `TFS=15m,1h` |
| `THR` | Signal threshold (default 45) | `THR=50` |
| `LEAN` | Also alert on half-threshold "lean" moves | `LEAN=1` |
| `SESSIONS` | Turn off the session heads-ups | `SESSIONS=0` |
| `ONCE` | Print the current state and exit | `ONCE=1` |

**Telegram instead of, or as well as, ntfy:**

1. Create a bot with @BotFather.
2. Send the bot a message.
3. Run the script with `TG_TOKEN=... TG_CHAT=...`.

Keep your tokens and topic out of this public repo.
