/* Wick — stocks, ETFs and metals via Twelve Data (free API key, CORS-enabled).
   Symbols are written "TD:AAPL", "TD:XAU/USD", or "TD:NVD@XETR" for a non-US listing.
   Free plan budget: ~8 requests/min and ~800/day, so: one request loads up to 2000 candles, and live prices are
   polled in one batched call for all open symbols, slowing down automatically when nothing moves. */
'use strict';

(() => {
  const BASE = 'https://api.twelvedata.com';
  const PREFIX = 'TD:';
  const NATIVE = { 60: '1min', 300: '5min', 900: '15min', 1800: '30min', 2700: '45min', 3600: '1h', 7200: '2h', 14400: '4h', 86400: '1day' };

  const POPULAR = [
    // metals (spot)
    { s: 'TD:XAU/USD', name: 'Gold spot', type: 'Metal', ex: 'Spot', plan: 'Basic' },
    { s: 'TD:SLV', name: 'Silver ETF (iShares) · free silver option', type: 'ETF', ex: 'US', plan: 'Basic' },
    { s: 'TD:SIVR', name: 'Physical Silver ETF (abrdn)', type: 'ETF', ex: 'US', plan: 'Basic' },
    { s: 'TD:PSLV', name: 'Sprott Physical Silver Trust', type: 'ETF', ex: 'US', plan: 'Basic' },
    { s: 'TD:XAG/USD', name: 'Silver spot · paid Twelve Data plan', type: 'Metal', ex: 'Spot', plan: 'Grow', alt: 'TD:SLV' },
    { s: 'TD:XPT/USD', name: 'Platinum spot · paid Twelve Data plan', type: 'Metal', ex: 'Spot', plan: 'Grow', alt: 'TD:PPLT' },
    { s: 'TD:XPD/USD', name: 'Palladium spot · paid Twelve Data plan', type: 'Metal', ex: 'Spot', plan: 'Grow', alt: 'TD:PALL' },
    // US stocks
    ...[['AAPL', 'Apple'], ['MSFT', 'Microsoft'], ['NVDA', 'NVIDIA'], ['TSLA', 'Tesla'], ['AMZN', 'Amazon'], ['GOOGL', 'Alphabet'], ['META', 'Meta Platforms'],
      ['NFLX', 'Netflix'], ['AMD', 'AMD'], ['AVGO', 'Broadcom'], ['PLTR', 'Palantir'], ['COIN', 'Coinbase'], ['MSTR', 'Strategy (MicroStrategy)'], ['HOOD', 'Robinhood'],
      ['JPM', 'JPMorgan Chase'], ['V', 'Visa'], ['BRK.B', 'Berkshire Hathaway B']].map(([s, name]) => ({ s: PREFIX + s, name, type: 'Stock', ex: 'US', plan: 'Basic' })),
    // ETFs
    ...[['SPY', 'S&P 500 ETF'], ['QQQ', 'Nasdaq-100 ETF'], ['IWM', 'Russell 2000 ETF'], ['DIA', 'Dow Jones ETF'], ['GLD', 'Gold ETF'], ['SLV', 'Silver ETF'],
      ['IBIT', 'iShares Bitcoin ETF'], ['ETHA', 'iShares Ethereum ETF'], ['TLT', '20+Y Treasury ETF'], ['PPLT', 'Platinum ETF'], ['PALL', 'Palladium ETF']].map(([s, name]) => ({ s: PREFIX + s, name, type: 'ETF', ex: 'US', plan: 'Basic' })),
  ];
  const popularBy = new Map(POPULAR.map((p) => [p.s, p]));
  const metaCache = W.store.get('tdMeta', {}); // symbol → {name, type, ex, currency}

  /* ---------- key + credit budget ---------- */
  const usage = Object.assign({ day: '', n: 0 }, W.store.get('tdUsage', {}));
  const today = () => new Date().toISOString().slice(0, 10);
  function spend(n = 1) { if (usage.day !== today()) { usage.day = today(); usage.n = 0; } usage.n += n; W.store.set('tdUsage', usage); }
  const key = () => (W.settings && W.settings.tdKey) || '';

  class TDError extends Error { constructor(msg, code) { super(msg); this.code = code; } }
  /* client-side pacing: stay under the free plan's 8 credits/minute instead of failing */
  const PER_MIN = 7, WINDOW = 61000;
  const stamps = []; // {t, c}
  let chain = Promise.resolve(), lastWaitToast = 0;
  const used = (now) => { while (stamps.length && now - stamps[0].t > WINDOW) stamps.shift(); return stamps.reduce((a, s) => a + s.c, 0); };
  function slot(c) {
    const run = chain.then(async () => {
      for (;;) {
        const now = Date.now();
        if (!stamps.length || used(now) + c <= PER_MIN) { stamps.push({ t: now, c }); return; }
        const wait = WINDOW - (now - stamps[0].t) + 100;
        if (now - lastWaitToast > 20000) { lastWaitToast = now; W.toast(`Twelve Data free plan allows 8 requests/min, so the next one goes out in ${Math.ceil(wait / 1000)}s.`, 'info', 5000); }
        W.bus.emit('tradfi-wait', wait);
        await new Promise((r) => setTimeout(r, wait));
      }
    });
    chain = run.catch(() => {});
    return run;
  }

  async function api(path, credits = 1, tries = 0) {
    const k = key() || 'demo';
    if (credits > 0) await slot(credits);
    const r = await fetch(`${BASE}/${path}${path.includes('?') ? '&' : '?'}apikey=${encodeURIComponent(k)}`);
    const j = await r.json().catch(() => ({}));
    spend(credits);
    if (j && j.status === 'error' && j.code === 429 && tries < 2 && !/day|daily/i.test(j.message || '')) {
      // the minute window is full (maybe from another tab using the same key): wait it out and retry
      stamps.push({ t: Date.now(), c: PER_MIN });
      return api(path, credits, tries + 1);
    }
    if (j && j.status === 'error') {
      if (j.code === 401 || j.code === 403) throw new TDError(key() ? (/plan|upgrade|grow|pro\b|venture/i.test(j.message || '') ? 'This symbol needs a paid Twelve Data plan' : 'Twelve Data rejected the request: ' + (j.message || 'check the API key in Settings → Data sources')) : 'Stocks and metals need a free Twelve Data API key: Settings → Data sources (takes 1 minute). The built-in demo key only covers a few symbols such as AAPL.', j.code);
      if (/available starting with|upgrad/i.test(j.message || '')) throw new TDError('This symbol needs a paid Twelve Data plan (Grow or higher), so the free key can’t load it', 'plan');
      if (j.code === 429) throw new TDError('Twelve Data free limit reached (8 requests/min, 800/day). Wait a minute, or the day resets at midnight UTC.', 429);
      throw new TDError(j.message || 'Twelve Data error', j.code);
    }
    if (!r.ok) throw new TDError('Twelve Data HTTP ' + r.status, r.status);
    return j;
  }

  /* ---------- symbol helpers ---------- */
  const is = (s) => typeof s === 'string' && s.startsWith(PREFIX);
  function parts(sym) { const raw = sym.slice(PREFIX.length); const [ticker, mic] = raw.split('@'); return { ticker, mic }; }
  const qs = (sym) => { const { ticker, mic } = parts(sym); return `symbol=${encodeURIComponent(ticker)}${mic ? '&mic_code=' + encodeURIComponent(mic) : ticker.includes('/') ? '' : '&country=United%20States'}`; };
  function meta(sym) {
    if (!is(sym)) return null;
    const p = popularBy.get(sym) || metaCache[sym] || {};
    const { ticker, mic } = parts(sym);
    const isMetal = /^X(AU|AG|PT|PD)\/USD$/.test(ticker) || p.type === 'Metal';
    return { name: ticker + (mic ? ' · ' + mic : ''), desc: p.name || ticker, type: isMetal ? 'Metal' : p.type || 'Stock', ex: p.ex || mic || '', kind: isMetal ? 'metal' : 'stock', plan: p.plan || null, alt: p.alt || null };
  }

  /* ---------- intervals ---------- */
  function plan(iv) {
    if (iv.unit === 's') throw new TDError('Second charts aren’t available for stocks/metals — pick 1m or higher.');
    if (iv.code === '1w') return { td: '1week', native: true };
    if (iv.unit === 'M') return { td: '1month', native: iv.n === 1 };
    if (iv.unit === 'w') return { td: '1week', native: false };
    if (NATIVE[iv.sec]) return { td: NATIVE[iv.sec], native: true };
    let best = 60; for (const s of Object.keys(NATIVE).map(Number)) if (s <= iv.sec && iv.sec % s === 0) best = s;
    return { td: NATIVE[best], native: false };
  }
  const parseTime = (dt) => (dt.length <= 10 ? Date.UTC(+dt.slice(0, 4), +dt.slice(5, 7) - 1, +dt.slice(8, 10)) : Date.parse(dt.replace(' ', 'T') + 'Z')) / 1000;
  const fmtEnd = (sec) => new Date(sec * 1000).toISOString().slice(0, 19).replace('T', ' ');

  async function loadBars(sym, ivCode, endSec, minBars = 600) {
    const iv = W.parseInterval(ivCode); if (!iv) throw new TDError('Bad interval ' + ivCode);
    const m = meta(sym);
    if (m && m.plan && m.plan !== 'Basic') {
      const e = new TDError(`${m.name} needs Twelve Data's paid "${m.plan}" plan, so the free key can't load it` + (m.alt ? `. Free alternative: ${m.alt.slice(3)}` : ''), 'plan');
      e.alt = m.alt; throw e;
    }
    const p = plan(iv);
    const size = Math.min(5000, Math.max(800, p.native ? minBars * 2 : minBars * 6));
    let path = `time_series?${qs(sym)}&interval=${p.td}&outputsize=${size}&timezone=UTC&order=asc`;
    if (endSec != null) path += `&end_date=${encodeURIComponent(fmtEnd(endSec - 1))}`;
    let j;
    try { j = await api(path); }
    catch (e) { if (endSec != null && /no data/i.test(e.message)) return { bars: [], base: null, exhausted: true }; throw e; }
    if (j.meta && !popularBy.has(sym)) { metaCache[sym] = { name: j.meta.symbol, type: j.meta.type || '', ex: j.meta.exchange || '', currency: j.meta.currency }; W.store.set('tdMeta', metaCache); }
    let base = (j.values || []).map((v) => {
      const vol = +v.volume || 0, c = +v.close;
      return { time: parseTime(v.datetime), open: +v.open, high: +v.high, low: +v.low, close: c, volume: vol, quoteVolume: vol * c, trades: 0, takerBuy: vol / 2 };
    }).filter((b) => isFinite(b.close)).sort((a, b) => a.time - b.time);
    const exhausted = (j.values || []).length < size;
    const bars = p.native ? base : W.data.aggregate(base, iv);
    return { bars, base: null, exhausted };
  }

  /* ---------- live prices: one batched poll for all open symbols ---------- */
  const subs = new Map(); // sym → Set of {cb, iv, ctx}
  const quotes = new Map(); // sym → {c, at, still}
  let timer = null, backoff = 0;
  function nextDelay() {
    const n = subs.size; if (!n) return null;
    const allStill = [...subs.keys()].every((s) => (quotes.get(s)?.still || 0) >= 3); // market closed / weekend
    const base = Math.max(60, n * 20) * 1000;
    return (allStill ? 5 * 60e3 : base) + backoff;
  }
  function schedule(delay) {
    clearTimeout(timer); timer = null;
    const d = delay ?? nextDelay(); if (d == null) return;
    timer = setTimeout(poll, d);
  }
  async function poll() {
    timer = null;
    const syms = [...subs.keys()]; if (!syms.length) return;
    if (usage.day === today() && usage.n > 760) { W.toast('Twelve Data daily credits almost used up, so live stock/metal updates are paused until midnight UTC.', 'warn', 8000); schedule(30 * 60e3); return; }
    try {
      const tickers = syms.map((s) => parts(s).ticker + (parts(s).mic ? ':' + parts(s).mic : ''));
      const j = await api(`price?symbol=${encodeURIComponent(tickers.join(','))}`, syms.length);
      backoff = 0;
      const now = Math.floor(Date.now() / 1000);
      syms.forEach((s, i) => {
        const rec = syms.length === 1 ? j : j[tickers[i]];
        const c = rec && +rec.price; if (!isFinite(c) || !c) return;
        const prev = quotes.get(s);
        quotes.set(s, { c, at: now, still: prev && prev.c === c ? (prev.still || 0) + 1 : 0 });
        for (const sub of subs.get(s) || []) emit(sub, c, now, prev);
      });
      W.bus.emit('tradfi-quotes');
    } catch (e) { backoff = Math.min(10 * 60e3, (backoff || 30e3) * 2); if (e.code === 429) W.toast(e.message, 'warn'); }
    schedule();
  }
  function emit(sub, c, now, prev) {
    const last = sub.ctx && sub.ctx.last ? sub.ctx.last() : null;
    const sec = sub.iv.sec;
    let t;
    if (!last) t = W.bucketStart(now, sub.iv);
    else if (now < W.barClose(last.time, sub.iv)) t = last.time;
    else {
      if (c === last.close) return; // market closed: don't invent empty bars
      t = sub.iv.unit === 'M' ? W.bucketStart(now, sub.iv) : last.time + Math.floor((now - last.time) / sec) * sec;
    }
    sub.cb({ time: t, open: c, high: c, low: c, close: c, volume: 0, quoteVolume: 0, trades: 0, takerBuy: 0, synthetic: true }, false);
    void prev;
  }
  function subscribe(sym, ivCode, cb, ctx) {
    const iv = W.parseInterval(ivCode);
    const sub = { cb, iv, ctx };
    if (!subs.has(sym)) subs.set(sym, new Set());
    subs.get(sym).add(sub);
    if (!timer) schedule(15000);
    return () => { const set = subs.get(sym); if (!set) return; set.delete(sub); if (!set.size) subs.delete(sym); if (!subs.size) { clearTimeout(timer); timer = null; } };
  }

  /* ---------- search ---------- */
  async function search(q) {
    const j = await api(`symbol_search?symbol=${encodeURIComponent(q)}&outputsize=25&show_plan=true`);
    const keep = new Set(['Common Stock', 'ETF', 'Depositary Receipt', 'Physical Currency', 'REIT', 'Index', 'Preferred Stock']);
    return (j.data || []).filter((d) => keep.has(d.instrument_type) || /metal/i.test(d.instrument_type)).map((d) => {
      const us = d.country === 'United States';
      const s = PREFIX + d.symbol + (us ? '' : '@' + d.mic_code);
      const planName = d.access?.global || null;
      if (!popularBy.has(s)) metaCache[s] = { name: d.instrument_name, type: d.instrument_type === 'Common Stock' ? 'Stock' : d.instrument_type, ex: d.exchange, plan: planName };
      return { s, name: d.instrument_name, type: d.instrument_type === 'Common Stock' ? 'Stock' : d.instrument_type, ex: d.exchange + (us ? '' : ' · ' + d.country), plan: planName };
    }).filter((r, i, arr) => arr.findIndex((x) => x.s === r.s) === i).sort((a, b) => (a.plan === 'Basic' ? 0 : 1) - (b.plan === 'Basic' ? 0 : 1));
  }
  async function testKey() { const j = await api('api_usage', 0); return j; }

  W.tradfi = {
    PREFIX, POPULAR, is, meta, loadBars, subscribe, search, testKey,
    quote: (s) => { const q = quotes.get(s); return q ? { c: q.c, chg: null } : null; },
    usage: () => (usage.day === today() ? usage.n : 0),
    hasKey: () => !!key(),
    localMatches(q) { const Q = q.toUpperCase(); return POPULAR.filter((p) => p.s.slice(3).startsWith(Q) || p.name.toUpperCase().includes(Q)); },
  };
})();
