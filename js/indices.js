/* Wick — synthetic market symbols: dominance (BTC.D, USDT.D…), TOTAL/TOTAL2/TOTAL3/OTHERS, and ratio/spread charts (SOL/ETH).

   Methodology (follows TradingView's published CRYPTOCAP definition):
   • Universe = top 125 coins by market cap (CoinGecko ranking), excluding wrapped/staked duplicates and
     tokenised funds/loans that are not crypto assets.
   • TOTAL = sum of the universe. OTHERS = TOTAL minus the 10 largest coins *at that moment* (re-ranked every bar).
   • Coins listed on Binance move with live Binance prices (any timeframe, incl. seconds).
     Coins not on Binance (e.g. HYPE, XMR, LEO) use CoinGecko's figure, refreshed every 10 minutes.
   • USDT / USDC supply history from DefiLlama.
   • Optional per-index calibration ("Match TradingView"): the user types the value TradingView shows and the
     series is scaled to it, because TradingView's exact coin list is not public. */
'use strict';

(() => {
  const DEFS = {
    'BTC.D': { name: 'Bitcoin dominance', kind: 'pct', f: (x) => x.btc / x.total * 100 },
    'ETH.D': { name: 'Ethereum dominance', kind: 'pct', f: (x) => x.eth / x.total * 100 },
    'USDT.D': { name: 'Tether dominance', kind: 'pct', f: (x) => x.usdt / x.total * 100 },
    'USDC.D': { name: 'USDC dominance', kind: 'pct', f: (x) => x.usdc / x.total * 100 },
    'STABLE.D': { name: 'All stablecoins dominance', kind: 'pct', f: (x) => x.stables / x.total * 100 },
    'OTHERS.D': { name: 'Others dominance (top 125 ex top 10)', kind: 'pct', f: (x) => x.others / x.total * 100 },
    'ALT.D': { name: 'Altcoin dominance (ex BTC, ETH, stables)', kind: 'pct', f: (x) => (x.total - x.btc - x.eth - x.stables) / x.total * 100 },
    'TOTAL': { name: 'Total crypto market cap (top 125)', kind: 'cap', f: (x) => x.total },
    'TOTAL2': { name: 'Total market cap ex BTC', kind: 'cap', f: (x) => x.total - x.btc },
    'TOTAL3': { name: 'Total market cap ex BTC & ETH', kind: 'cap', f: (x) => x.total - x.btc - x.eth },
    'OTHERS': { name: 'Market cap ex top 10', kind: 'cap', f: (x) => x.others },
    'TOTALES': { name: 'Total ex stablecoins', kind: 'cap', f: (x) => x.total - x.stables },
    'STABLE.C': { name: 'Stablecoin market cap', kind: 'cap', f: (x) => x.stables },
  };
  const UNIVERSE = 125;
  const STABLE = new Set(['usdt', 'usdc', 'dai', 'fdusd', 'usde', 'usds', 'pyusd', 'tusd', 'busd', 'usdd', 'rlusd', 'usd1', 'usdx', 'gho', 'frax', 'lusd', 'usdb', 'eurc', 'usdtb', 'bfusd', 'usdf', 'usdg', 'usdo', 'usd0', 'crvusd', 'eurs', 'usdai', 'usdp', 'gusd']);
  // wrapped / staked duplicates and tokenised funds or loans (double counting or not crypto assets)
  const EXCLUDE = new Set(['wbtc', 'weth', 'wbeth', 'steth', 'wsteth', 'weeth', 'cbbtc', 'bnsol', 'jitosol', 'reth', 'meth', 'ezeth', 'lbtc', 'solvbtc', 'cbeth',
    'btcb', 'bsc-usd', 'wtrx', 'susde', 'susds', 'syrupusdc', 'sdai', 'msol', 'jupsol', 'rseth', 'oseth', 'tbtc', 'wbnb', 'wavax', 'wsol', 'clbtc', 'fbtc', 'pumpbtc',
    'figr_heloc', 'usdy', 'usyc', 'buidl', 'ousg', 'ustb', 'benji', 'jtrsy', 'jaaa', 'bcap', 'usdm', 'stusds']);

  /* ---------- reference snapshot ---------- */
  let ref = null, refPromise = null;
  const REF_TTL = 10 * 60e3;
  async function loadRef(force) {
    if (ref && !force && Date.now() - ref.at < REF_TTL) return ref;
    if (refPromise) return refPromise;
    refPromise = (async () => {
      const cached = W.store.get('mktref2');
      if (!ref && cached && Date.now() - cached.at < REF_TTL) return (ref = cached);
      let markets = null;
      try {
        const r = await fetch('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1');
        if (r.ok) markets = await r.json();
      } catch { /* offline / rate limited */ }
      if (!Array.isArray(markets) || !markets.length) {
        if (ref) return ref;                     // keep using what we have
        if (cached) return (ref = cached);      // stale but real
        throw new Error('market cap data unavailable (CoinGecko unreachable)');
      }
      if (!W.data.tickers.size) await W.data.loadTickers().catch(() => {});
      const seen = new Set(), coins = [];
      for (const c of markets) {
        const s = (c.symbol || '').toLowerCase();
        if (!c.market_cap || !c.current_price || EXCLUDE.has(s) || seen.has(s)) continue;
        seen.add(s);
        const b = s.toUpperCase();
        const meta = W.data.symbol(b + 'USDT');
        const tk = W.data.tickers.get(b + 'USDT');
        // only trust the Binance pair if its price agrees with CoinGecko (same ticker can be a different coin)
        const onBinance = !!(meta && meta.st === 'TRADING' && tk && Math.abs(tk.c / c.current_price - 1) < 0.15) && !STABLE.has(s);
        coins.push({ b, name: c.name, cap: c.market_cap, price: c.current_price, sup: c.market_cap / c.current_price, onBinance, stable: STABLE.has(s) });
        if (coins.length >= UNIVERSE) break;
      }
      ref = { at: Date.now(), coins };
      W.store.set('mktref2', ref);
      return ref;
    })();
    try { return await refPromise; } finally { refPromise = null; }
  }

  /* ---------- stablecoin supply history (daily) ---------- */
  const stableHist = { USDT: null, USDC: null };
  let stablePromise = null, stableFailedAt = 0;
  async function loadStableHist() {
    if (stableHist.USDT) return stableHist;
    if (stablePromise) return stablePromise;
    if (Date.now() - stableFailedAt < 30 * 60e3) return stableHist; // don't hammer a failing source
    const cached = W.store.get('stablehist');
    if (cached && Date.now() - cached.at < 12 * 3600e3) { Object.assign(stableHist, cached.d); return stableHist; }
    stablePromise = (async () => {
      // 1) DefiLlama (full history). Note: it sometimes sends a duplicated CORS header that browsers reject.
      try {
        const get = async (id) => { const r = await fetch(`https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=${id}`); if (!r.ok) throw new Error(r.status); return (await r.json()).map((x) => [+x.date, x.totalCirculatingUSD?.peggedUSD ?? x.totalCirculating?.peggedUSD ?? 0]); };
        const [a, b] = await Promise.all([get(1), get(2)]);
        if (a.length && b.length) { stableHist.USDT = a; stableHist.USDC = b; }
      } catch { /* try CoinGecko */ }
      // 2) CoinGecko daily market caps (last 365 days on the free API)
      if (!stableHist.USDT) {
        try {
          const get = async (id) => { const r = await fetch(`https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=365&interval=daily`); if (!r.ok) throw new Error(r.status); return (await r.json()).market_caps.map(([t, v]) => [Math.floor(t / 1000), v]); };
          const [a, b] = await Promise.all([get('tether'), get('usd-coin')]);
          if (a.length && b.length) { stableHist.USDT = a; stableHist.USDC = b; }
        } catch { /* constant supply fallback */ }
      }
      if (stableHist.USDT) W.store.set('stablehist', { at: Date.now(), d: stableHist }); else stableFailedAt = Date.now();
      return stableHist;
    })();
    try { return await stablePromise; } finally { stablePromise = null; }
  }
  function stableAt(name, t, now) {
    const h = stableHist[name];
    if (!h || !h.length) return now;
    if (t >= h[h.length - 1][0] + 86400) return now;
    if (t < h[0][0]) return h[0][1];
    let lo = 0, hi = h.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (h[m][0] <= t) lo = m; else hi = m - 1; }
    // scale history so the latest point equals today's CoinGecko figure (removes provider differences)
    return h[lo][1] * (now / (h[h.length - 1][1] || now));
  }

  /* ---------- calibration ("Match TradingView") ---------- */
  const calib = W.store.get('idxCalib', {});
  const factor = (sym) => calib[sym]?.f || 1;

  /* ---------- parsing ---------- */
  const RATIO = /^([A-Z0-9]+)\/([A-Z0-9]+)$/;
  function resolvePair(x) { if (W.data.symbol(x)) return x; if (W.data.symbol(x + 'USDT')) return x + 'USDT'; return null; }
  function parse(sym) {
    if (DEFS[sym]) return { type: 'index', def: DEFS[sym] };
    const m = RATIO.exec(sym);
    if (m) { const a = resolvePair(m[1]), b = resolvePair(m[2]); if (a && b) return { type: 'ratio', a, b }; }
    return null;
  }

  /* ---------- helpers ---------- */
  async function pool(items, n, fn) {
    const out = new Array(items.length); let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch { out[k] = null; } } }));
    return out;
  }
  /** carry-forward lookup; before the first bar it back-fills with the first known bar */
  function cursorFor(bars) {
    let j = 0;
    return (t) => { if (!bars || !bars.length) return null; if (t < bars[0].time) return bars[0]; while (j + 1 < bars.length && bars[j + 1].time <= t) j++; return bars[j]; };
  }

  /** market-cap components. capOf(coin) returns that coin's cap (or null → CoinGecko snapshot). */
  function components(r, capOf, t, live) {
    let btc = 0, eth = 0, usdt = 0, usdc = 0, stables = 0, total = 0;
    const top = new Float64Array(10); // running 10 largest caps
    for (const c of r.coins) {
      let cap;
      if (c.b === 'USDT' || c.b === 'USDC') cap = live ? c.cap : stableAt(c.b, t, c.cap);
      else if (c.onBinance) { cap = capOf(c); if (cap == null || !isFinite(cap) || cap <= 0) cap = c.cap; }
      else cap = c.cap;
      total += cap;
      if (c.b === 'BTC') btc = cap; else if (c.b === 'ETH') eth = cap;
      if (c.b === 'USDT') usdt = cap; else if (c.b === 'USDC') usdc = cap;
      if (c.stable) stables += cap;
      if (cap > top[9]) { let k = 9; while (k > 0 && top[k - 1] < cap) { top[k] = top[k - 1]; k--; } top[k] = cap; }
    }
    let top10 = 0; for (let k = 0; k < 10; k++) top10 += top[k];
    return { btc, eth, usdt, usdc, stables, total, others: total - top10 };
  }

  /* per-coin bar cache so several index charts share one download */
  const cache = new Map();
  function coinBars(sym, ivCode, endSec, minBars) {
    const key = `${sym}|${ivCode}|${endSec ?? 'now'}|${minBars}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 60e3) return hit.p;
    const p = W.data.loadBars(sym, ivCode, endSec, minBars, true);
    cache.set(key, { at: Date.now(), p });
    p.catch(() => cache.delete(key));
    if (cache.size > 600) cache.delete(cache.keys().next().value);
    return p;
  }

  /* ---------- loading ---------- */
  async function loadBars(sym, ivCode, endSec, minBars = 600) {
    const P = parse(sym); if (!P) throw new Error('Unknown symbol ' + sym);
    if (P.type === 'ratio') {
      const [A, B] = await Promise.all([coinBars(P.a, ivCode, endSec, minBars), coinBars(P.b, ivCode, endSec, minBars)]);
      const cb = cursorFor(B.bars);
      const bars = [];
      for (const a of A.bars) {
        if (a.time < (B.bars[0]?.time ?? Infinity)) continue;
        const b = cb(a.time); if (!b || !b.close) continue;
        const o = a.open / b.open, c = a.close / b.close;
        bars.push({ time: a.time, open: o, close: c, high: Math.max(o, c, a.high / b.high), low: Math.min(o, c, a.low / b.low), volume: a.quoteVolume, quoteVolume: a.quoteVolume, trades: 0, takerBuy: a.quoteVolume / 2 });
      }
      return { bars, base: null, exhausted: A.exhausted || B.exhausted };
    }
    const r = await loadRef();
    await loadStableHist();
    const live = r.coins.filter((c) => c.onBinance);
    const per = await pool(live, 8, (c) => coinBars(c.b + 'USDT', ivCode, endSec, minBars));
    const btcIdx = live.findIndex((c) => c.b === 'BTC');
    if (btcIdx < 0 || !per[btcIdx]) throw new Error('could not load BTC prices');
    const master = per[btcIdx].bars;
    const curs = new Map(live.map((c, i) => [c.b, cursorFor(per[i]?.bars)]));
    const k = factor(sym), bars = [];
    for (const m of master) {
      const rows = new Map();
      for (const c of live) { const b = curs.get(c.b)(m.time); if (b) rows.set(c.b, b); }
      const at = (key) => (c) => { const x = rows.get(c.b); return x ? x[key] * c.sup : null; };
      const fo = P.def.f(components(r, at('open'), m.time)) * k, fc = P.def.f(components(r, at('close'), m.time)) * k;
      const fh = P.def.f(components(r, at('high'), m.time)) * k, fl = P.def.f(components(r, at('low'), m.time)) * k;
      let vol = 0; for (const x of rows.values()) if (x.time === m.time) vol += x.quoteVolume || 0;
      bars.push({ time: m.time, open: fo, close: fc, high: Math.max(fo, fc, fh, fl), low: Math.min(fo, fc, fh, fl), volume: vol, quoteVolume: vol, trades: 0, takerBuy: vol / 2 });
    }
    return { bars, base: null, exhausted: !!per[btcIdx].exhausted };
  }

  /** live value right now from the 1-second mini-ticker feed */
  function liveValue(P, sym, useOpen) {
    const T = W.data.tickers;
    if (P.type === 'ratio') { const a = T.get(P.a), b = T.get(P.b); if (!a || !b) return null; return useOpen ? a.o / b.o : a.c / b.c; }
    if (!ref) return null;
    const v = P.def.f(components(ref, (c) => { const t = T.get(c.b + 'USDT'); return t ? (useOpen ? t.o : t.c) * c.sup : null; }, Date.now() / 1000, true));
    return isFinite(v) ? v * factor(sym) : null;
  }
  function subscribe(sym, ivCode, cb) {
    const P = parse(sym); if (!P) return () => {};
    const iv = W.parseInterval(ivCode);
    let cur = null;
    const refresher = setInterval(() => loadRef(true).catch(() => {}), REF_TTL);
    const off = W.bus.on('tickers', () => {
      const v = liveValue(P, sym); if (v == null) return;
      const t = W.bucketStart(Math.floor(Date.now() / 1000), iv);
      if (!cur || cur.time !== t) cur = { time: t, open: cur ? cur.close : v, high: v, low: v, close: v, volume: 0, quoteVolume: 0, trades: 0, takerBuy: 0, synthetic: true };
      cur.close = v; cur.high = Math.max(cur.high, v); cur.low = Math.min(cur.low, v);
      cb({ ...cur }, false);
    });
    return () => { off(); clearInterval(refresher); };
  }

  /** live quote for watchlists/search: {c, chg} — change vs 24h-open prices */
  W.indexQuote = (sym) => {
    const P = parse(sym); if (!P) return null;
    if (P.type === 'index' && !ref) { loadRef().catch(() => {}); return null; }
    const c = liveValue(P, sym), o = liveValue(P, sym, true);
    if (c == null || o == null) return null;
    return { c, chg: P.type === 'index' && P.def.kind === 'pct' ? c - o : (c / o - 1) * 100 };
  };

  W.indices = {
    DEFS,
    is: (s) => !!parse(s),
    parse,
    meta(sym) {
      const P = parse(sym); if (!P) return null;
      if (P.type === 'ratio') { const a = W.data.symbol(P.a), b = W.data.symbol(P.b); return { name: `${a.b}/${b.b}`, desc: `Ratio ${P.a} ÷ ${P.b}`, kind: 'ratio' }; }
      return { name: sym, desc: P.def.name, kind: P.def.kind, calibrated: !!calib[sym] };
    },
    loadBars, subscribe, loadRef,
    list: () => Object.entries(DEFS).map(([k, v]) => ({ s: k, name: v.name, kind: v.kind })),
    /** raw (uncalibrated) live value */
    rawNow(sym) { const P = parse(sym); if (!P || P.type !== 'index') return null; const v = liveValue(P, sym); return v == null ? null : v / factor(sym); },
    calibrate(sym, target) {
      const raw = this.rawNow(sym); if (!raw || !(target > 0)) return false;
      calib[sym] = { f: target / raw, at: Date.now(), target };
      W.store.set('idxCalib', calib); return true;
    },
    resetCalibration(sym) { delete calib[sym]; W.store.set('idxCalib', calib); },
    calibrations: () => calib,
    /** live caps of the universe (for the market heatmap) */
    universeNow() {
      if (!ref) return [];
      const T = W.data.tickers;
      return ref.coins.map((c) => { const t = c.onBinance ? T.get(c.b + 'USDT') : null; return { b: c.b, name: c.name, cap: t ? t.c * c.sup : c.cap, chg: t ? t.chg : null, onBinance: c.onBinance, stable: c.stable }; });
    },
  };
})();
