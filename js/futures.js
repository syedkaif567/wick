/* Wick — derivatives data: open interest, funding, long/short ratio, live liquidations.
   Binance USDⓈ-M futures first, Bybit linear as fallback (and for history older than 30 days). */
'use strict';

(() => {
  const FAPI = ['https://fapi.binance.com'];
  const BYBIT = ['https://api.bybit.com', 'https://api.bytick.com'];

  async function get(hosts, path) {
    let err;
    for (const h of hosts) {
      try {
        const r = await fetch(h + path);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (j && j.retCode != null && j.retCode !== 0) throw new Error(j.retMsg || 'bybit error');
        return j;
      } catch (e) { err = e; }
    }
    throw err;
  }
  const status = { binance: 'unknown', bybit: 'unknown' };

  /* ---------- futures symbol list ---------- */
  let perps = null;
  async function perpSet() {
    if (perps) return perps;
    const cached = W.store.get('perps');
    if (cached && Date.now() - cached.at < 12 * 3600e3) return (perps = new Set(cached.list));
    try {
      const info = await get(FAPI, '/fapi/v1/exchangeInfo');
      perps = new Set(info.symbols.filter((s) => s.contractType === 'PERPETUAL' && s.status === 'TRADING').map((s) => s.symbol));
      status.binance = 'ok';
    } catch {
      status.binance = 'blocked';
      try {
        const j = await get(BYBIT, '/v5/market/instruments-info?category=linear&limit=1000');
        perps = new Set(j.result.list.filter((s) => s.contractType === 'LinearPerpetual').map((s) => s.symbol));
        status.bybit = 'ok';
      } catch { perps = new Set(); }
    }
    if (perps.size) W.store.set('perps', { at: Date.now(), list: [...perps] });
    return perps;
  }

  /** map a spot pair to its USDT-margined perpetual: FETUSDT→FETUSDT, PEPEUSDT→1000PEPEUSDT (price ×1000) */
  function perpForSync(sym) {
    if (!perps || !sym) return null;
    const s = sym.toUpperCase();
    if (perps.has(s)) return { perp: s, mult: 1 };
    for (const [pre, mult] of [['1000', 1000], ['1000000', 1e6], ['1M', 1e6], ['10000', 1e4], ['100', 100]]) if (perps.has(pre + s)) return { perp: pre + s, mult };
    const m = /^1000+(.+)$/.exec(s); if (m && perps.has(s)) return { perp: s, mult: 1 };
    return null;
  }
  async function perpFor(sym) { await perpSet(); return perpForSync(sym); }

  /* ---------- period mapping ---------- */
  const BIN_P = ['5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d'];
  const BY_P = { '5m': '5min', '15m': '15min', '30m': '30min', '1h': '1h', '4h': '4h', '1d': '1d' };
  const PSEC = { '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '2h': 7200, '4h': 14400, '6h': 21600, '12h': 43200, '1d': 86400 };
  /** best data period for a chart interval (largest period ≤ interval) */
  function periodFor(sec, set = BIN_P) { let p = set[0]; for (const x of set) if (PSEC[x] <= sec) p = x; return p; }

  /* ---------- open interest history (USD value) ---------- */
  async function openInterest(symbol, periodSec, startSec, endSec) {
    const out = new Map();
    const thirty = Date.now() / 1000 - 29.5 * 86400;
    // Binance: only the last 30 days
    if (endSec > thirty) {
      try {
        const p = periodFor(periodSec);
        let end = endSec * 1000;
        const from = Math.max(startSec, thirty) * 1000;
        for (let page = 0; page < 12 && end > from; page++) {
          const rows = await get(FAPI, `/futures/data/openInterestHist?symbol=${symbol}&period=${p}&limit=500&endTime=${Math.floor(end)}`);
          if (!rows.length) break;
          for (const r of rows) out.set(Math.floor(r.timestamp / 1000), +r.sumOpenInterestValue);
          end = rows[0].timestamp - 1;
          if (rows.length < 500) break;
        }
        status.binance = 'ok';
      } catch { status.binance = 'blocked'; }
    }
    // Bybit for anything older / if Binance failed
    const need = out.size ? Math.min(...out.keys()) : endSec;
    if (need > startSec + periodSec) {
      try {
        const p = periodFor(periodSec, Object.keys(BY_P));
        let cursor = '', guard = 0;
        do {
          const j = await get(BYBIT, `/v5/market/open-interest?category=linear&symbol=${symbol}&intervalTime=${BY_P[p]}&limit=200&startTime=${startSec * 1000}&endTime=${need * 1000}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
          for (const r of j.result.list) { const t = Math.floor(+r.timestamp / 1000); if (!out.has(t)) out.set(t, { coin: +r.openInterest }); }
          cursor = j.result.nextPageCursor;
          guard++;
        } while (cursor && guard < 40);
        status.bybit = 'ok';
      } catch { status.bybit = 'blocked'; }
    }
    return out; // values: USD number (Binance) or {coin} (Bybit; caller multiplies by price)
  }

  /* ---------- funding rate history ---------- */
  async function funding(symbol, startSec, endSec) {
    const out = [];
    try {
      let start = startSec * 1000;
      for (let page = 0; page < 10; page++) {
        const rows = await get(FAPI, `/fapi/v1/fundingRate?symbol=${symbol}&limit=1000&startTime=${start}&endTime=${endSec * 1000}`);
        for (const r of rows) out.push({ t: Math.floor(r.fundingTime / 1000), v: +r.fundingRate });
        if (rows.length < 1000) break;
        start = rows[rows.length - 1].fundingTime + 1;
      }
      return out;
    } catch { /* fall through */ }
    let end = endSec * 1000;
    for (let page = 0; page < 15; page++) {
      const j = await get(BYBIT, `/v5/market/funding/history?category=linear&symbol=${symbol}&limit=200&startTime=${startSec * 1000}&endTime=${end}`);
      const rows = j.result.list;
      for (const r of rows) out.push({ t: Math.floor(+r.fundingRateTimestamp / 1000), v: +r.fundingRate });
      if (rows.length < 200) break;
      end = +rows[rows.length - 1].fundingRateTimestamp - 1;
    }
    return out.sort((a, b) => a.t - b.t);
  }

  /* ---------- long/short account ratio (last 30 days on Binance) ---------- */
  async function longShort(symbol, periodSec, kind = 'global') {
    const p = periodFor(periodSec);
    const path = kind === 'top' ? 'topLongShortPositionRatio' : 'globalLongShortAccountRatio';
    try {
      const rows = await get(FAPI, `/futures/data/${path}?symbol=${symbol}&period=${p}&limit=500`);
      return rows.map((r) => ({ t: Math.floor(r.timestamp / 1000), v: +r.longShortRatio, long: +r.longAccount }));
    } catch {
      const j = await get(BYBIT, `/v5/market/account-ratio?category=linear&symbol=${symbol}&period=${BY_P[periodFor(periodSec, Object.keys(BY_P))]}&limit=500`);
      return j.result.list.map((r) => ({ t: Math.floor(+r.timestamp / 1000), v: +r.buyRatio / Math.max(+r.sellRatio, 1e-9), long: +r.buyRatio })).sort((a, b) => a.t - b.t);
    }
  }

  /* ---------- futures klines (fallback: spot) ---------- */
  async function klines(symbol, interval, limit, endSec) {
    const map = (k) => ({ time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5], quoteVolume: +k[7], trades: k[8], takerBuy: +k[9] });
    try {
      return (await get(FAPI, `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}${endSec ? '&endTime=' + (endSec * 1000 - 1) : ''}`)).map(map);
    } catch {
      return (await W.data.api(`/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${Math.min(limit, 1000)}${endSec ? '&endTime=' + (endSec * 1000 - 1) : ''}`)).map(map);
    }
  }

  /* ---------- live liquidations (real, from the exchange) ---------- */
  const liqs = []; // {s, side:'long'|'short', p, q, usd, t}
  const liqTotals = { long: 0, short: 0, since: Date.now() };
  const bySym = new Map(); // per-coin liquidation totals since the app opened
  let liqWs = null, liqRetry = 0;
  function connectLiqs() {
    try { liqWs = new WebSocket('wss://fstream.binance.com/ws/!forceOrder@arr'); } catch { return; }
    liqWs.onmessage = (e) => {
      let d; try { d = JSON.parse(e.data); } catch { return; }
      const o = d.o; if (!o) return;
      const p = +o.ap || +o.p, q = +o.z || +o.q;
      const rec = { s: o.s, side: o.S === 'SELL' ? 'long' : 'short', p, q, usd: p * q, t: o.T || Date.now() };
      liqs.unshift(rec); if (liqs.length > 3000) liqs.length = 3000;
      const agg = bySym.get(rec.s) || { s: rec.s, long: 0, short: 0, n: 0, last: 0 }; agg[rec.side] += rec.usd; agg.n++; agg.last = rec.t; bySym.set(rec.s, agg);
      liqTotals[rec.side] += rec.usd;
      W.bus.emit('liquidation', rec);
    };
    liqWs.onopen = () => { liqRetry = 0; W.bus.emit('liq-status', 'live'); };
    liqWs.onclose = () => { W.bus.emit('liq-status', 'down'); setTimeout(connectLiqs, Math.min(30000, 2000 * 2 ** liqRetry++)); };
    liqWs.onerror = () => { try { liqWs.close(); } catch { /* */ } };
  }
  setTimeout(connectLiqs, 1500);

  W.futures = { perpSet, openInterest, funding, longShort, klines, periodFor, PSEC, liqs, liqTotals, status,
    bySym,
    async hasPerp(sym) { return !!(await perpFor(sym)); },
    perpFor, perpForSync,
    /** liquidations for a spot symbol (handles 1000PEPE-style contracts; price converted to spot) */
    liqsFor(spot) {
      const m = perpForSync(spot); if (!m) return [];
      return liqs.filter((l) => l.s === m.perp).map((l) => m.mult === 1 ? l : { ...l, p: l.p / m.mult });
    } };
})();
