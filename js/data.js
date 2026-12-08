/* Wick — market data layer (Binance public spot API, no key required) */
'use strict';

(() => {
  const REST_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api1.binance.com', 'https://api3.binance.com'];
  const WS_HOSTS = ['wss://data-stream.binance.vision/stream', 'wss://stream.binance.com:9443/stream', 'wss://stream.binance.com:443/stream'];
  let restIdx = 0;

  async function api(path) {
    let lastErr;
    for (let attempt = 0; attempt < REST_HOSTS.length; attempt++) {
      const host = REST_HOSTS[(restIdx + attempt) % REST_HOSTS.length];
      try {
        const r = await fetch(host + path);
        if (r.status === 451 || r.status === 403) throw new Error('blocked ' + r.status);
        if (!r.ok) {
          const body = await r.text();
          const e = new Error(`HTTP ${r.status}: ${body.slice(0, 160)}`);
          e.fatal = r.status === 400; // bad symbol etc — no point retrying elsewhere
          throw e;
        }
        restIdx = (restIdx + attempt) % REST_HOSTS.length;
        return await r.json();
      } catch (e) { lastErr = e; if (e.fatal) throw e; }
    }
    throw lastErr;
  }

  const mapKline = (k) => ({ time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5], quoteVolume: +k[7], trades: k[8], takerBuy: +k[9] });

  async function rawKlines(symbol, interval, { endTime, startTime, limit = 1000 } = {}) {
    let q = `/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    if (endTime != null) q += `&endTime=${endTime}`;
    if (startTime != null) q += `&startTime=${startTime}`;
    return (await api(q)).map(mapKline);
  }

  /** aggregate base bars into custom buckets */
  function aggregate(baseBars, iv) {
    const out = [];
    let cur = null;
    for (const b of baseBars) {
      const t = W.bucketStart(b.time, iv);
      if (!cur || cur.time !== t) {
        cur = { time: t, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, quoteVolume: b.quoteVolume, trades: b.trades, takerBuy: b.takerBuy };
        out.push(cur);
      } else {
        cur.high = Math.max(cur.high, b.high); cur.low = Math.min(cur.low, b.low); cur.close = b.close;
        cur.volume += b.volume; cur.quoteVolume += b.quoteVolume; cur.trades += b.trades; cur.takerBuy += b.takerBuy;
      }
    }
    return out;
  }

  /**
   * Load bars for any interval (native or custom). Returns {bars, exhausted, base}.
   * For custom intervals the base bars are also returned so live ticks can be re-aggregated.
   */
  async function loadBars(symbol, ivCode, endTimeSec, minBars = 600, raw = false) {
    if (W.tradfi && W.tradfi.is(symbol)) return W.tradfi.loadBars(symbol, ivCode, endTimeSec, minBars);
    if (!raw && W.indices && W.indices.is(symbol)) return W.indices.loadBars(symbol, ivCode, endTimeSec, minBars);
    const iv = W.parseInterval(ivCode);
    if (!iv) throw new Error('Bad interval ' + ivCode);
    if (iv.native) {
      const bars = await rawKlines(symbol, iv.code, { endTime: endTimeSec != null ? endTimeSec * 1000 - 1 : undefined, limit: 1000 });
      return { bars, base: null, exhausted: bars.length < 1000 };
    }
    const ratio = iv.unit === 'M' ? iv.n : iv.sec / W.NATIVE[iv.base];
    const pages = W.clamp(Math.ceil((minBars * ratio) / 1000), 1, 8);
    let base = [], end = endTimeSec != null ? endTimeSec * 1000 - 1 : undefined, exhausted = false;
    for (let p = 0; p < pages; p++) {
      const chunk = await rawKlines(symbol, iv.base, { endTime: end, limit: 1000 });
      base = chunk.concat(base);
      if (chunk.length < 1000) { exhausted = true; break; }
      end = chunk[0].time * 1000 - 1;
    }
    // drop a partial leading bucket so the first custom bar is complete
    if (!exhausted && base.length) {
      const firstBucket = W.bucketStart(base[0].time, iv);
      if (firstBucket !== base[0].time) base = base.filter((b) => W.bucketStart(b.time, iv) !== firstBucket);
    }
    return { bars: aggregate(base, iv), base, exhausted };
  }

  /* ---------- symbols ---------- */
  let symbols = null; // [{s, b, q, st, tick}]
  let symbolMap = new Map();
  async function loadSymbols() {
    const cached = W.store.get('symbols');
    if (cached && Date.now() - cached.at < 12 * 3600e3 && cached.list?.length) {
      symbols = cached.list;
    } else {
      const info = await api('/api/v3/exchangeInfo');
      symbols = info.symbols.map((s) => {
        const pf = s.filters.find((f) => f.filterType === 'PRICE_FILTER');
        return { s: s.symbol, b: s.baseAsset, q: s.quoteAsset, st: s.status, tick: pf ? +pf.tickSize : 0.01 };
      });
      W.store.set('symbols', { at: Date.now(), list: symbols });
    }
    symbolMap = new Map(symbols.map((x) => [x.s, x]));
    return symbols;
  }

  /* ---------- 24h stats (snapshot + live mini-ticker) ---------- */
  const tickers = new Map(); // symbol → {c, o, h, l, v, q, chg}
  async function loadTickers() {
    const all = await api('/api/v3/ticker/24hr?type=MINI');
    for (const t of all) {
      const c = +t.lastPrice, o = +t.openPrice;
      tickers.set(t.symbol, { c, o, h: +t.highPrice, l: +t.lowPrice, v: +t.volume, q: +t.quoteVolume, chg: o ? (c / o - 1) * 100 : 0 });
    }
    W.bus.emit('tickers', null);
  }

  /* ---------- listing / last-trade dates ---------- */
  const dates = W.store.get('dates', {}); // symbol → {first, last?}
  const pending = new Map();
  const queue = [];
  let active = 0;
  const saveDates = W.debounce(() => W.store.set('dates', dates), 1000);
  function pump() {
    while (active < 3 && queue.length) {
      const job = queue.shift();
      active++;
      job().finally(() => { active--; pump(); });
    }
  }
  /** first candle ever on Binance (+ last candle for delisted pairs) */
  function getDates(symbol) {
    const meta = symbolMap.get(symbol);
    const cached = dates[symbol];
    const needLast = meta && meta.st !== 'TRADING';
    if (cached && (!needLast || cached.last)) return Promise.resolve(cached);
    if (pending.has(symbol)) return pending.get(symbol);
    const p = new Promise((resolve) => {
      queue.push(async () => {
        try {
          const first = await rawKlines(symbol, '1d', { startTime: 0, limit: 1 });
          const rec = { first: first[0]?.time ?? null };
          if (needLast) {
            const last = await rawKlines(symbol, '1d', { limit: 1 });
            rec.last = last[0]?.time ?? null;
          }
          dates[symbol] = rec; saveDates(); resolve(rec);
        } catch { resolve(null); }
        finally { pending.delete(symbol); }
      });
      pump();
    });
    pending.set(symbol, p);
    return p;
  }

  /* ---------- websocket multiplexer ---------- */
  class Stream {
    constructor() {
      this.handlers = new Map(); // stream → Set(fn)
      this.ws = null; this.hostIdx = 0; this.reqId = 1; this.failures = 0;
      this.toSub = new Set(); this.toUnsub = new Set();
      this.flush = W.debounce(() => this._flush(), 120);
      this.status = 'connecting';
      this.connect();
    }
    connect() {
      const url = WS_HOSTS[this.hostIdx % WS_HOSTS.length];
      let ws;
      try { ws = new WebSocket(url); } catch { return this._retry(); }
      this.ws = ws;
      ws.onopen = () => {
        this.failures = 0; this._setStatus('live');
        const all = [...this.handlers.keys()];
        for (let i = 0; i < all.length; i += 200) this._send('SUBSCRIBE', all.slice(i, i + 200));
        this.toSub.clear(); this.toUnsub.clear();
      };
      ws.onmessage = (e) => {
        let msg; try { msg = JSON.parse(e.data); } catch { return; }
        if (!msg.stream) return;
        const set = this.handlers.get(msg.stream);
        if (set) for (const fn of set) { try { fn(msg.data); } catch (err) { console.error(err); } }
      };
      ws.onclose = () => { if (this.ws === ws) this._retry(); };
      ws.onerror = () => { try { ws.close(); } catch { /* */ } };
    }
    _retry() {
      this._setStatus('reconnecting');
      this.failures++;
      if (this.failures % 2 === 0) this.hostIdx++;
      const wait = Math.min(15000, 500 * 2 ** Math.min(this.failures, 5));
      setTimeout(() => this.connect(), wait);
    }
    _setStatus(s) { this.status = s; W.bus.emit('ws-status', s); }
    _send(method, params) {
      if (!params.length || !this.ws || this.ws.readyState !== 1) return;
      this.ws.send(JSON.stringify({ method, params, id: this.reqId++ }));
    }
    _flush() {
      const sub = [...this.toSub], unsub = [...this.toUnsub];
      this.toSub.clear(); this.toUnsub.clear();
      for (let i = 0; i < unsub.length; i += 200) this._send('UNSUBSCRIBE', unsub.slice(i, i + 200));
      for (let i = 0; i < sub.length; i += 200) this._send('SUBSCRIBE', sub.slice(i, i + 200));
    }
    /** subscribe(name, fn) → unsubscribe() */
    subscribe(name, fn) {
      if (!this.handlers.has(name)) {
        this.handlers.set(name, new Set());
        this.toUnsub.delete(name); this.toSub.add(name); this.flush();
      }
      this.handlers.get(name).add(fn);
      return () => {
        const set = this.handlers.get(name);
        if (!set) return;
        set.delete(fn);
        if (!set.size) { this.handlers.delete(name); this.toSub.delete(name); this.toUnsub.add(name); this.flush(); }
      };
    }
  }

  const stream = new Stream();

  // keep the 24h ticker map live for everything (watchlist, screener, alerts)
  stream.subscribe('!miniTicker@arr', (arr) => {
    for (const t of arr) {
      const c = +t.c, o = +t.o;
      tickers.set(t.s, { c, o, h: +t.h, l: +t.l, v: +t.v, q: +t.q, chg: o ? (c / o - 1) * 100 : 0 });
    }
    W.bus.emit('tickers', arr);
  });

  /** live kline subscription for any interval; cb(bar, isClosed) receives bars at the requested interval */
  function subscribeKlines(symbol, ivCode, cb, ctx) {
    if (W.tradfi && W.tradfi.is(symbol)) return W.tradfi.subscribe(symbol, ivCode, cb, ctx);
    if (W.indices && W.indices.is(symbol)) return W.indices.subscribe(symbol, ivCode, cb);
    const iv = W.parseInterval(ivCode);
    const name = `${symbol.toLowerCase()}@kline_${iv.base}`;
    return stream.subscribe(name, (d) => {
      const k = d.k;
      cb({ time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v, quoteVolume: +k.q, trades: k.n, takerBuy: +k.V }, k.x);
    });
  }

  W.data = {
    api, loadBars, aggregate, loadSymbols, loadTickers, getDates, subscribeKlines, stream,
    get symbols() { return symbols || []; },
    symbol: (s) => symbolMap.get(s),
    tickers,
    datesCache: dates,
  };
})();
