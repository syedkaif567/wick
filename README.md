# Wick

A personal crypto charting terminal that runs entirely in the browser using live Binance data. It needs no backend, no account and no API key.

![HTML](https://img.shields.io/badge/HTML-vanilla-orange) ![JS](https://img.shields.io/badge/JavaScript-no%20build-yellow) ![Data](https://img.shields.io/badge/data-Binance%20public%20API-f0b90b)

**Live demo → https://syedkaif567.github.io/wick/**

![Chart view](screenshots/chart.jpg)

| Liquidation heatmap | Market overview |
|---|---|
| ![Liquidations](screenshots/liquidations.jpg) | ![Market](screenshots/market.jpg) |

## Run it

- **Locally:** download or clone the repo and double-click `index.html`. It opens in Chrome or Edge.
- **Online:** https://syedkaif567.github.io/wick/ (no install).

If charts show "Could not load data", Binance is blocked on your network. A VPN fixes it.

## Features

**Views:** Chart · Liquidations · Market

- **Charts:** 15 chart types (candles, hollow, Heikin Ashi, bars, line, step, area, baseline, columns, high-low, Renko, Line Break, Kagi, Point & Figure, Range bars). Log, percent, indexed and inverted scales. Endless history, bar-close countdown and session breaks.
- **Symbols:** every Binance spot pair, plus market indices (BTC.D, ETH.D, USDT.D, TOTAL, TOTAL2, TOTAL3, OTHERS.D …) and ratio charts such as `SOL/ETH` or `BTC/PAXG`.
- **Stocks & metals:** US and global stocks, ETFs and spot metals through Twelve Data (free key, entered in Settings, never stored in code).
- **Timeframes:** 1s to 1M, plus any custom interval (10m, 45m, 5h, 2D, 3M …).
- **Layouts:** 1–16 charts with symbol, interval, crosshair and date-range sync. Named layouts can be saved and loaded.
- **Indicators:** 45 built-in, unlimited per chart, with templates and per-line style and visibility controls. Includes derivatives indicators: Open Interest, Funding, Long/Short ratio, Taker Delta.
- **My scripts:** write your own indicators in sandboxed JavaScript with Pine-style helpers (`ta.rsi`, `ta.ema`, `plot`, `input` …).
- **Confluence engine:** a port of the *Binance Macro Confluence Structure Engine v2* Pine script.
- **Drawing:** trend lines, rays, channels, rectangles, Fib, long/short R:R, fixed-range volume profile, anchored VWAP, measure and text. Hold Ctrl to snap to OHLC.
- **Alerts:** price, trend-line and indicator alerts, with sound and desktop notifications.
- **Replay:** bar replay at 0.5–50 bars per second.
- **Liquidation heatmap:** estimated liquidation levels from open interest and leverage tiers, plus live real liquidations shown as bubbles.
- **Market:** total cap, dominance, Fear & Greed, market-cap heatmap, and top gainers and losers.
- **Panels:** watchlists, order book, live trades, liquidation feed, data window and screener.
- **Extras:** CSV export, screenshot to clipboard, command palette (Ctrl+K), dark, light and OLED themes, and time zones.

## Keys

| Key | Action | Key | Action |
|---|---|---|---|
| type letters | symbol search | type digits | interval |
| `/` | indicators | `Ctrl+K` | command palette |
| `Alt+T H V F B M` | trend / h-line / v-line / fib / box / measure | `Alt+A` | alert |
| `Alt+R` | reset view | `Del` | delete drawing |
| `Ctrl+Z` | undo | `Space` / `→` | replay play / step |

## Limits

- Alerts fire only while the tab is open, because there is no server.
- Settings, drawings and layouts are saved in your browser only (localStorage).
- Futures data (OI, funding, liquidations) comes from Binance Futures, with Bybit as backup.
- Dominance and TOTAL follow TradingView's method using CoinGecko and Binance data, so raw values can differ slightly.
- Liquidation heatmap levels are estimates.

## Structure

```
index.html
css/app.css
js/        app logic (data, charts, indicators, drawings, panels, liquidation map, market)
vendor/    TradingView Lightweight Charts (Apache 2.0)
```

## Credits

Charts are rendered with [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache 2.0, see `vendor/`).
