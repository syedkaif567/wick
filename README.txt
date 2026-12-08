WICK - personal crypto charting terminal
========================================

RUN IT (Windows)
  1. Unzip this folder anywhere (e.g. Desktop\wick).
  2. Double-click index.html - it opens in Chrome/Edge. That's it.
  (Live data comes straight from Binance's free public API. No account, no key.)

  If charts say "Could not load data", Binance is blocked on your network/ISP.
  A VPN fixes it.

WHAT'S IN IT
  3 views (top-left tabs):  Chart | Liquidations | Market

  Charts      15 chart types: candles, hollow, Heikin Ashi, bars, line, step, area, baseline,
              columns, high-low + Renko, Line Break, Kagi, Point & Figure, Range bars
              log / percent / indexed / inverted scales, endless history, bar-close countdown,
              session breaks
  Stocks/metals  US & global stocks, ETFs, gold/silver/platinum/palladium spot (Twelve Data,
              free key in Settings -> Data sources). PAXG = live gold with no key.
  Symbols     every Binance spot pair + market indices: BTC.D ETH.D USDT.D USDC.D STABLE.D
              OTHERS.D ALT.D TOTAL TOTAL2 TOTAL3 OTHERS TOTALES STABLE.C (live, any timeframe)
              + ratio/spread charts: type SOL/ETH, PEPE/DOGE, BTC/PAXG...
  Timeframes  1s up to 1M + any custom interval (10m, 45m, 5h, 2D, 2W, 3M...)
  Layouts     1-16 charts, sync symbol/interval/crosshair/date range, save & load named layouts
  Indicators  45, unlimited per chart, templates, copy to all charts. Every indicator has:
              Inputs / Style (turn each line on/off, colour, width, dash, price label, fill,
              edit/add/remove levels) / Visibility (hide on chosen timeframes)
              Derivatives: Open Interest, Funding Rate, Long/Short ratio, Taker Delta, RVOL
              + Pivots, ZigZag, LinReg channel, Squeeze, TSI, Fisher, Chop, Alligator, Envelope,
              UO, Ichimoku, SuperTrend, VWAP, VPVR, BB, KC, Donchian, RSI, MACD, Stoch... 
  My scripts  write your own indicators: Indicators -> My scripts -> + New script.
              JavaScript with Pine-style helpers (ta.rsi, ta.ema, plot, input, signal...),
              examples + reference built in, sandboxed (no internet, no access to your data).
              Pine scripts don't run as-is - paste them to Claude to convert.
  Confluence  "Binance Macro Confluence Structure Engine v2" (your Pine script, ported):
              Indicators -> search "confluence".
  Drawing     trend, ray, extended, arrow, h-line/ray, v-line, channel, rectangle, Fib,
              long/short (R:R + P&L), FIXED-RANGE VOLUME PROFILE, ANCHORED VWAP, measure, text
  Snapping    HOLD CTRL = crosshair + drawings land on the exact candle open/high/low/close
              HOLD SHIFT while drawing = keep the line flat
  Alerts      price, trend-line (follows the slope), and indicator alerts (RSI crosses 70,
              MACD crosses signal...) with sound + desktop notification
  Replay      bar replay with step back / forward, 0.5-50 bars/sec
  Liquidation heatmap   estimated liquidation levels from open interest + leverage tiers,
              ranges 12h 24h 3d 1W 2W 1M 3M 6M 1Y All, level profile, cluster stats,
              live REAL liquidations as bubbles. (Estimates - same idea as the paid sites.)
  Market      total cap, dominance, Fear & Greed, dominance/total mini charts,
              market-cap heatmap, top gainers/losers/volume
  Panels      watchlists (multiple + colour flags), order book, live trades, live
              liquidations feed, alerts, data window, screener
  Search      first-candle date next to every pair; delisted pairs show when they died
  Extras      CSV export (with indicator values), screenshot -> clipboard, command palette,
              dark/light/OLED, time zones

KEYS
  just type letters  symbol search        just type digits  interval (15, 4h, 2D)
  /                  indicators           Ctrl+K            command palette
  Alt+T H V F B M    trend/hline/vline/fib/box/measure
  Alt+A              alert                Alt+R             reset view
  Del                delete drawing       Ctrl+Z            undo
  Space / Right      replay play / step   Esc               cancel
  Right-click chart  alert / line at that price, replay, screenshot...

LIMITS (honest)
  - Stocks/metals: free Twelve Data plan = ~800 requests/day, 8/min. One request loads
    up to 2000 candles; live prices poll about once a minute (slower when the market is
    closed). No second-level charts, no liquidations/open interest for stocks.
  - Alerts only fire while the tab is open (no server).
  - Everything saves in this browser only (localStorage).
  - Spot charts are Binance; futures data (OI, funding, liquidations) is Binance Futures,
    with Bybit as backup. If both are blocked where you are, those parts show 'unavailable'.
  - Dominance/TOTAL use TradingView's method (top 125 coins, top 10 re-ranked live) on
    CoinGecko + Binance data. TradingView's exact coin list isn't public, so raw values can
    differ a bit (e.g. OTHERS.D). Right-click any index chart -> "Match TradingView value",
    type the number TradingView shows, and Wick locks to it (history + live).
  - The liquidation feed only shows liquidations that happen while Wick is open (exchanges
    don't publish history). Use the coin filter / "By coin" view to see small coins like FET.

Charts drawn with TradingView Lightweight Charts (open source, Apache 2.0, see vendor/).
