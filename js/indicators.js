/* Wick — indicator library. Every calc returns arrays aligned to bars (null = no value). */
'use strict';

(() => {
  const N = (n) => new Array(n).fill(null);

  /* ---------- primitives ---------- */
  const src = (bars, s) => bars.map((b) => {
    switch (s) {
      case 'open': return b.open; case 'high': return b.high; case 'low': return b.low;
      case 'hl2': return (b.high + b.low) / 2; case 'hlc3': return (b.high + b.low + b.close) / 3;
      case 'ohlc4': return (b.open + b.high + b.low + b.close) / 4; case 'volume': return b.volume;
      default: return b.close;
    }
  });
  function sma(a, n) {
    const out = N(a.length); let sum = 0, cnt = 0;
    for (let i = 0; i < a.length; i++) {
      const v = a[i];
      if (v != null) { sum += v; cnt++; }
      if (i >= n && a[i - n] != null) { sum -= a[i - n]; cnt--; }
      if (i >= n - 1 && cnt === n) out[i] = sum / n;
    }
    return out;
  }
  function ema(a, n, alpha) {
    const out = N(a.length); const k = alpha ?? 2 / (n + 1);
    let prev = null, seed = 0, seen = 0;
    for (let i = 0; i < a.length; i++) {
      const v = a[i];
      if (v == null) continue;
      if (prev == null) { seed += v; seen++; if (seen === n) { prev = seed / n; out[i] = prev; } continue; }
      prev = v * k + prev * (1 - k); out[i] = prev;
    }
    return out;
  }
  const rma = (a, n) => ema(a, n, 1 / n);
  function wma(a, n) {
    const out = N(a.length); const denom = (n * (n + 1)) / 2;
    for (let i = n - 1; i < a.length; i++) {
      let s = 0, ok = true;
      for (let j = 0; j < n; j++) { const v = a[i - j]; if (v == null) { ok = false; break; } s += v * (n - j); }
      if (ok) out[i] = s / denom;
    }
    return out;
  }
  function stdev(a, n) {
    const out = N(a.length); const m = sma(a, n);
    for (let i = n - 1; i < a.length; i++) {
      if (m[i] == null) continue;
      let s = 0; for (let j = 0; j < n; j++) s += (a[i - j] - m[i]) ** 2;
      out[i] = Math.sqrt(s / n);
    }
    return out;
  }
  function highest(a, n) { const out = N(a.length); for (let i = n - 1; i < a.length; i++) { let h = -Infinity; for (let j = 0; j < n; j++) h = Math.max(h, a[i - j]); out[i] = h; } return out; }
  function lowest(a, n) { const out = N(a.length); for (let i = n - 1; i < a.length; i++) { let l = Infinity; for (let j = 0; j < n; j++) l = Math.min(l, a[i - j]); out[i] = l; } return out; }
  const trueRange = (bars) => bars.map((b, i) => i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close)));
  const atr = (bars, n) => rma(trueRange(bars), n);
  const sub = (a, b) => a.map((v, i) => (v == null || b[i] == null) ? null : v - b[i]);
  function rsiArr(a, n) {
    const g = a.map((v, i) => i === 0 || v == null || a[i - 1] == null ? 0 : Math.max(v - a[i - 1], 0));
    const l = a.map((v, i) => i === 0 || v == null || a[i - 1] == null ? 0 : Math.max(a[i - 1] - v, 0));
    g[0] = null; l[0] = null;
    const ag = rma(g, n), al = rma(l, n);
    return ag.map((v, i) => v == null || al[i] == null ? null : al[i] === 0 ? 100 : 100 - 100 / (1 + v / al[i]));
  }
  function stochOf(a, hiA, loA, n) {
    const hh = highest(hiA, n), ll = lowest(loA, n);
    return a.map((v, i) => hh[i] == null || v == null ? null : hh[i] === ll[i] ? 50 : (100 * (v - ll[i])) / (hh[i] - ll[i]));
  }
  const maBy = (type, a, n) => type === 'EMA' ? ema(a, n) : type === 'WMA' ? wma(a, n) : type === 'RMA' ? rma(a, n) : sma(a, n);

  const SRC = { key: 'source', label: 'Source', type: 'select', options: ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'], def: 'close' };
  const len = (def, label = 'Length') => ({ key: 'length', label, type: 'int', def, min: 1, max: 1000 });
  const C = { blue: '#5b9cff', orange: '#ff9f43', purple: '#b67cff', teal: '#2ed3b7', red: '#ff5c7a', green: '#3ccf91', yellow: '#f5c84c', gray: '#8a93a6', pink: '#ff7ac6' };

  /* ---------- definitions ---------- */
  const defs = [
    { id: 'vol', name: 'Volume', short: 'Vol', group: 'Volume', pane: 'vol',
      params: [{ key: 'ma', label: 'MA length (0 = off)', type: 'int', def: 20, min: 0, max: 500 }],
      plots: [{ key: 'vol', type: 'hist', title: 'Volume', color: C.gray }, { key: 'ma', type: 'line', title: 'MA', color: C.blue, width: 1 }],
      calc(b, p) {
        const up = W.cssVar('--up') || '#22c39a', dn = W.cssVar('--down') || '#f0506e';
        return { vol: b.map((x) => x.volume), ma: p.ma ? sma(b.map((x) => x.volume), p.ma) : N(b.length),
          colors: { vol: b.map((x) => (x.close >= x.open ? up : dn) + '70') } };
      } },
    { id: 'sma', name: 'Moving Average (Simple)', short: 'SMA', group: 'Trend', pane: 'overlay', params: [len(20), SRC],
      plots: [{ key: 'v', type: 'line', title: 'SMA', color: C.blue }], calc: (b, p) => ({ v: sma(src(b, p.source), p.length) }) },
    { id: 'ema', name: 'Moving Average (Exponential)', short: 'EMA', group: 'Trend', pane: 'overlay', params: [len(21), SRC],
      plots: [{ key: 'v', type: 'line', title: 'EMA', color: C.orange }], calc: (b, p) => ({ v: ema(src(b, p.source), p.length) }) },
    { id: 'wma', name: 'Moving Average (Weighted)', short: 'WMA', group: 'Trend', pane: 'overlay', params: [len(20), SRC],
      plots: [{ key: 'v', type: 'line', title: 'WMA', color: C.purple }], calc: (b, p) => ({ v: wma(src(b, p.source), p.length) }) },
    { id: 'hma', name: 'Hull Moving Average', short: 'HMA', group: 'Trend', pane: 'overlay', params: [len(55), SRC],
      plots: [{ key: 'v', type: 'line', title: 'HMA', color: C.teal }],
      calc: (b, p) => { const s = src(b, p.source), n = p.length; const raw = sub(wma(s, Math.round(n / 2)).map((v) => v == null ? null : 2 * v), wma(s, n)); return { v: wma(raw, Math.round(Math.sqrt(n))) }; } },
    { id: 'vwma', name: 'Volume Weighted MA', short: 'VWMA', group: 'Trend', pane: 'overlay', params: [len(20), SRC],
      plots: [{ key: 'v', type: 'line', title: 'VWMA', color: C.pink }],
      calc: (b, p) => { const s = src(b, p.source); const pv = sma(s.map((v, i) => v * b[i].volume), p.length), vv = sma(b.map((x) => x.volume), p.length); return { v: pv.map((x, i) => x == null || !vv[i] ? null : x / vv[i]) }; } },
    { id: 'ema4', name: 'EMA 20/50/100/200', short: 'EMA', group: 'Trend', pane: 'overlay',
      legend: (p) => `EMA ${p.l1}/${p.l2}/${p.l3}/${p.l4}`,
      params: [{ key: 'l1', label: 'Fast length', type: 'int', def: 20, min: 1, max: 1000 }, { key: 'l2', label: 'Length 2', type: 'int', def: 50, min: 1, max: 1000 },
        { key: 'l3', label: 'Length 3', type: 'int', def: 100, min: 1, max: 1000 }, { key: 'l4', label: 'Slow length', type: 'int', def: 200, min: 1, max: 1000 }, SRC],
      plots: [{ key: 'a', type: 'line', title: 'EMA 1', color: '#f23645', width: 1 }, { key: 'b', type: 'line', title: 'EMA 2', color: '#ff9800', width: 1 },
        { key: 'c', type: 'line', title: 'EMA 3', color: '#00e5ff', width: 1 }, { key: 'd', type: 'line', title: 'EMA 4', color: '#2962ff', width: 2 }],
      calc: (b, p) => { const s = src(b, p.source); return { a: ema(s, p.l1), b: ema(s, p.l2), c: ema(s, p.l3), d: ema(s, p.l4) }; } },
    { id: 'ma_ribbon', name: 'EMA Ribbon (8/13/21/34/55)', short: 'Ribbon', group: 'Trend', pane: 'overlay', params: [],
      plots: [8, 13, 21, 34, 55].map((n, i) => ({ key: 'e' + n, type: 'line', title: 'EMA' + n, color: ['#ffe066', '#ffb347', '#ff7f50', '#ff5c7a', '#b67cff'][i], width: 1 })),
      calc: (b) => { const c = src(b, 'close'); const o = {}; for (const n of [8, 13, 21, 34, 55]) o['e' + n] = ema(c, n); return o; } },
    { id: 'vwap', name: 'VWAP (anchored session)', short: 'VWAP', group: 'Volume', pane: 'overlay',
      params: [{ key: 'anchor', label: 'Anchor', type: 'select', options: ['Day', 'Week', 'Month'], def: 'Day' },
        { key: 'mult', label: 'Band multiplier (0 = off)', type: 'float', def: 1, min: 0, max: 5, step: 0.5 }],
      plots: [{ key: 'v', type: 'line', title: 'VWAP', color: C.yellow, width: 2 }, { key: 'u', type: 'line', title: 'Upper', color: C.yellow + '88', width: 1, style: 2 }, { key: 'l', type: 'line', title: 'Lower', color: C.yellow + '88', width: 1, style: 2 }],
      calc(b, p) {
        const v = N(b.length), u = N(b.length), l = N(b.length);
        let key = null, pv = 0, vol = 0, pv2 = 0;
        for (let i = 0; i < b.length; i++) {
          const d = new Date(b[i].time * 1000);
          const k = p.anchor === 'Month' ? d.getUTCFullYear() * 12 + d.getUTCMonth() : p.anchor === 'Week' ? Math.floor((b[i].time - 4 * 86400) / 604800) : Math.floor(b[i].time / 86400);
          if (k !== key) { key = k; pv = 0; vol = 0; pv2 = 0; }
          const tp = (b[i].high + b[i].low + b[i].close) / 3;
          pv += tp * b[i].volume; vol += b[i].volume; pv2 += tp * tp * b[i].volume;
          if (vol > 0) { v[i] = pv / vol; if (p.mult) { const sd = Math.sqrt(Math.max(pv2 / vol - v[i] * v[i], 0)); u[i] = v[i] + p.mult * sd; l[i] = v[i] - p.mult * sd; } }
        }
        return { v, u, l };
      } },
    { id: 'bb', name: 'Bollinger Bands', short: 'BB', group: 'Volatility', pane: 'overlay',
      params: [len(20), { key: 'mult', label: 'StdDev', type: 'float', def: 2, min: 0.1, max: 10, step: 0.1 }, SRC],
      plots: [{ key: 'm', type: 'line', title: 'Basis', color: C.orange, width: 1 }, { key: 'u', type: 'line', title: 'Upper', color: C.blue, width: 1 }, { key: 'l', type: 'line', title: 'Lower', color: C.blue, width: 1 }],
      fill: ['u', 'l', '#5b9cff14'],
      calc: (b, p) => { const s = src(b, p.source); const m = sma(s, p.length), sd = stdev(s, p.length); return { m, u: m.map((v, i) => v == null ? null : v + p.mult * sd[i]), l: m.map((v, i) => v == null ? null : v - p.mult * sd[i]) }; } },
    { id: 'kc', name: 'Keltner Channels', short: 'KC', group: 'Volatility', pane: 'overlay',
      params: [len(20), { key: 'mult', label: 'ATR mult', type: 'float', def: 2, min: 0.1, max: 10, step: 0.1 }],
      plots: [{ key: 'm', type: 'line', title: 'Basis', color: C.teal, width: 1 }, { key: 'u', type: 'line', title: 'Upper', color: C.teal + 'aa', width: 1 }, { key: 'l', type: 'line', title: 'Lower', color: C.teal + 'aa', width: 1 }],
      fill: ['u', 'l', '#2ed3b712'],
      calc: (b, p) => { const m = ema(src(b, 'close'), p.length), a = atr(b, p.length); return { m, u: m.map((v, i) => v == null || a[i] == null ? null : v + p.mult * a[i]), l: m.map((v, i) => v == null || a[i] == null ? null : v - p.mult * a[i]) }; } },
    { id: 'dc', name: 'Donchian Channels', short: 'DC', group: 'Volatility', pane: 'overlay', params: [len(20)],
      plots: [{ key: 'u', type: 'line', title: 'Upper', color: C.purple, width: 1 }, { key: 'm', type: 'line', title: 'Basis', color: C.orange, width: 1 }, { key: 'l', type: 'line', title: 'Lower', color: C.purple, width: 1 }],
      fill: ['u', 'l', '#b67cff12'],
      calc: (b, p) => { const u = highest(b.map((x) => x.high), p.length), l = lowest(b.map((x) => x.low), p.length); return { u, l, m: u.map((v, i) => v == null ? null : (v + l[i]) / 2) }; } },
    { id: 'ichimoku', name: 'Ichimoku Cloud', short: 'Ichimoku', group: 'Trend', pane: 'overlay',
      params: [{ key: 'conv', label: 'Conversion', type: 'int', def: 9 }, { key: 'base', label: 'Base', type: 'int', def: 26 }, { key: 'spanB', label: 'Span B', type: 'int', def: 52 }, { key: 'disp', label: 'Displacement', type: 'int', def: 26 }],
      plots: [{ key: 'conv', type: 'line', title: 'Conversion', color: C.blue, width: 1 }, { key: 'base', type: 'line', title: 'Base', color: C.red, width: 1 },
        { key: 'lag', type: 'line', title: 'Lagging', color: C.green, width: 1, shiftKey: 'lagShift' },
        { key: 'a', type: 'line', title: 'Span A', color: '#3ccf9199', width: 1, shiftKey: 'leadShift' }, { key: 'b', type: 'line', title: 'Span B', color: '#ff5c7a99', width: 1, shiftKey: 'leadShift' }],
      fill: ['a', 'b', 'cloud'],
      calc(b, p) {
        const hi = b.map((x) => x.high), lo = b.map((x) => x.low);
        const mid = (n) => { const h = highest(hi, n), l = lowest(lo, n); return h.map((v, i) => v == null ? null : (v + l[i]) / 2); };
        const conv = mid(p.conv), base = mid(p.base), sb = mid(p.spanB);
        const a = conv.map((v, i) => v == null || base[i] == null ? null : (v + base[i]) / 2);
        return { conv, base, a, b: sb, lag: b.map((x) => x.close), shifts: { lagShift: -(p.disp - 1), leadShift: p.disp - 1 } };
      } },
    { id: 'supertrend', name: 'SuperTrend', short: 'ST', group: 'Trend', pane: 'overlay',
      params: [{ key: 'length', label: 'ATR length', type: 'int', def: 10 }, { key: 'mult', label: 'Factor', type: 'float', def: 3, step: 0.1 }],
      plots: [{ key: 'up', type: 'line', title: 'Up', color: C.green, width: 2 }, { key: 'dn', type: 'line', title: 'Down', color: C.red, width: 2 }],
      calc(b, p) {
        const a = atr(b, p.length), up = N(b.length), dn = N(b.length);
        let fu = null, fl = null, dir = 1;
        for (let i = 0; i < b.length; i++) {
          if (a[i] == null) continue;
          const hl2 = (b[i].high + b[i].low) / 2, bu = hl2 + p.mult * a[i], bl = hl2 - p.mult * a[i];
          const pc = i ? b[i - 1].close : b[i].close;
          const nfu = fu == null || bu < fu || pc > fu ? bu : fu;
          const nfl = fl == null || bl > fl || pc < fl ? bl : fl;
          if (fu != null) { if (dir === -1 && b[i].close > fu) dir = 1; else if (dir === 1 && b[i].close < fl) dir = -1; }
          fu = nfu; fl = nfl;
          if (dir === 1) up[i] = fl; else dn[i] = fu;
        }
        return { up, dn };
      } },
    { id: 'psar', name: 'Parabolic SAR', short: 'SAR', group: 'Trend', pane: 'overlay',
      params: [{ key: 'start', label: 'Start', type: 'float', def: 0.02, step: 0.01 }, { key: 'inc', label: 'Increment', type: 'float', def: 0.02, step: 0.01 }, { key: 'max', label: 'Max', type: 'float', def: 0.2, step: 0.01 }],
      plots: [{ key: 'v', type: 'dots', title: 'SAR', color: C.blue }],
      calc(b, p) {
        const out = N(b.length); if (b.length < 2) return { v: out };
        let up = b[1].close >= b[0].close, af = p.start, ep = up ? b[0].high : b[0].low, sar = up ? b[0].low : b[0].high;
        for (let i = 1; i < b.length; i++) {
          sar = sar + af * (ep - sar);
          if (up) {
            sar = Math.min(sar, b[i - 1].low, i > 1 ? b[i - 2].low : b[i - 1].low);
            if (b[i].low < sar) { up = false; sar = ep; ep = b[i].low; af = p.start; }
            else if (b[i].high > ep) { ep = b[i].high; af = Math.min(af + p.inc, p.max); }
          } else {
            sar = Math.max(sar, b[i - 1].high, i > 1 ? b[i - 2].high : b[i - 1].high);
            if (b[i].high > sar) { up = true; sar = ep; ep = b[i].high; af = p.start; }
            else if (b[i].low < ep) { ep = b[i].low; af = Math.min(af + p.inc, p.max); }
          }
          out[i] = sar;
        }
        return { v: out };
      } },
    { id: 'vpvr', name: 'Volume Profile (Visible Range)', short: 'VPVR', group: 'Volume', pane: 'overlay', custom: 'vpvr',
      params: [{ key: 'rows', label: 'Rows', type: 'int', def: 40, min: 8, max: 200 }, { key: 'va', label: 'Value area %', type: 'int', def: 70, min: 10, max: 100 }, { key: 'width', label: 'Width %', type: 'int', def: 28, min: 5, max: 80 }],
      plots: [], calc: () => ({}) },
    { id: 'rsi', name: 'Relative Strength Index', short: 'RSI', group: 'Momentum', pane: 'new', params: [len(14), SRC],
      plots: [{ key: 'v', type: 'line', title: 'RSI', color: C.purple }, { key: 'ma', type: 'line', title: 'MA', color: C.yellow, width: 1 }],
      levels: [70, 50, 30], range: [0, 100],
      calc: (b, p) => { const v = rsiArr(src(b, p.source), p.length); return { v, ma: sma(v, 14) }; } },
    { id: 'macd', name: 'MACD', short: 'MACD', group: 'Momentum', pane: 'new',
      params: [{ key: 'fast', label: 'Fast', type: 'int', def: 12 }, { key: 'slow', label: 'Slow', type: 'int', def: 26 }, { key: 'signal', label: 'Signal', type: 'int', def: 9 }, SRC],
      plots: [{ key: 'h', type: 'hist', title: 'Histogram', color: C.gray }, { key: 'm', type: 'line', title: 'MACD', color: C.blue }, { key: 's', type: 'line', title: 'Signal', color: C.orange }],
      levels: [0],
      calc(b, p) {
        const s = src(b, p.source), m = sub(ema(s, p.fast), ema(s, p.slow)), sg = ema(m, p.signal), h = sub(m, sg);
        const colors = h.map((v, i) => v == null ? null : v >= 0 ? (h[i - 1] != null && v < h[i - 1] ? '#3ccf9177' : '#3ccf91') : (h[i - 1] != null && v > h[i - 1] ? '#ff5c7a77' : '#ff5c7a'));
        return { m, s: sg, h, colors: { h: colors } };
      } },
    { id: 'stoch', name: 'Stochastic', short: 'Stoch', group: 'Momentum', pane: 'new',
      params: [{ key: 'k', label: '%K length', type: 'int', def: 14 }, { key: 'ks', label: '%K smoothing', type: 'int', def: 3 }, { key: 'd', label: '%D smoothing', type: 'int', def: 3 }],
      plots: [{ key: 'k', type: 'line', title: '%K', color: C.blue }, { key: 'd', type: 'line', title: '%D', color: C.orange }], levels: [80, 20], range: [0, 100],
      calc: (b, p) => { const k = sma(stochOf(src(b, 'close'), b.map((x) => x.high), b.map((x) => x.low), p.k), p.ks); return { k, d: sma(k, p.d) }; } },
    { id: 'stochrsi', name: 'Stochastic RSI', short: 'StochRSI', group: 'Momentum', pane: 'new',
      params: [{ key: 'rsi', label: 'RSI length', type: 'int', def: 14 }, { key: 'st', label: 'Stoch length', type: 'int', def: 14 }, { key: 'k', label: 'K', type: 'int', def: 3 }, { key: 'd', label: 'D', type: 'int', def: 3 }],
      plots: [{ key: 'k', type: 'line', title: 'K', color: C.blue }, { key: 'd', type: 'line', title: 'D', color: C.orange }], levels: [80, 20], range: [0, 100],
      calc(b, p) {
        const r = rsiArr(src(b, 'close'), p.rsi);
        const first = r.findIndex((v) => v != null);
        const st = N(b.length);
        if (first >= 0) { const tail = r.slice(first); const s = stochOf(tail, tail, tail, p.st); s.forEach((v, i) => { st[first + i] = v; }); }
        const k = sma(st, p.k); return { k, d: sma(k, p.d) };
      } },
    { id: 'cci', name: 'Commodity Channel Index', short: 'CCI', group: 'Momentum', pane: 'new', params: [len(20)],
      plots: [{ key: 'v', type: 'line', title: 'CCI', color: C.teal }], levels: [100, 0, -100],
      calc(b, p) {
        const tp = src(b, 'hlc3'), m = sma(tp, p.length), out = N(b.length);
        for (let i = p.length - 1; i < b.length; i++) { let md = 0; for (let j = 0; j < p.length; j++) md += Math.abs(tp[i - j] - m[i]); md /= p.length; out[i] = md ? (tp[i] - m[i]) / (0.015 * md) : 0; }
        return { v: out };
      } },
    { id: 'atr', name: 'Average True Range', short: 'ATR', group: 'Volatility', pane: 'new', params: [len(14)],
      plots: [{ key: 'v', type: 'line', title: 'ATR', color: C.red }], calc: (b, p) => ({ v: atr(b, p.length) }) },
    { id: 'adx', name: 'ADX / DMI', short: 'ADX', group: 'Trend', pane: 'new', params: [len(14), { key: 'smooth', label: 'ADX smoothing', type: 'int', def: 14 }],
      plots: [{ key: 'adx', type: 'line', title: 'ADX', color: C.yellow, width: 2 }, { key: 'pdi', type: 'line', title: '+DI', color: C.green, width: 1 }, { key: 'mdi', type: 'line', title: '-DI', color: C.red, width: 1 }], levels: [25],
      calc(b, p) {
        const pdm = b.map((x, i) => { if (!i) return 0; const u = x.high - b[i - 1].high, d = b[i - 1].low - x.low; return u > d && u > 0 ? u : 0; });
        const mdm = b.map((x, i) => { if (!i) return 0; const u = x.high - b[i - 1].high, d = b[i - 1].low - x.low; return d > u && d > 0 ? d : 0; });
        const tr = rma(trueRange(b), p.length), sp = rma(pdm, p.length), sm = rma(mdm, p.length);
        const pdi = sp.map((v, i) => v == null || !tr[i] ? null : 100 * v / tr[i]), mdi = sm.map((v, i) => v == null || !tr[i] ? null : 100 * v / tr[i]);
        const dx = pdi.map((v, i) => v == null ? null : (v + mdi[i]) === 0 ? 0 : 100 * Math.abs(v - mdi[i]) / (v + mdi[i]));
        return { adx: rma(dx, p.smooth), pdi, mdi };
      } },
    { id: 'obv', name: 'On Balance Volume', short: 'OBV', group: 'Volume', pane: 'new', params: [],
      plots: [{ key: 'v', type: 'line', title: 'OBV', color: C.blue }],
      calc: (b) => { let o = 0; return { v: b.map((x, i) => { if (i) o += x.close > b[i - 1].close ? x.volume : x.close < b[i - 1].close ? -x.volume : 0; return o; }) }; } },
    { id: 'mfi', name: 'Money Flow Index', short: 'MFI', group: 'Volume', pane: 'new', params: [len(14)],
      plots: [{ key: 'v', type: 'line', title: 'MFI', color: C.pink }], levels: [80, 20], range: [0, 100],
      calc(b, p) {
        const tp = src(b, 'hlc3'), out = N(b.length);
        for (let i = p.length; i < b.length; i++) {
          let pos = 0, neg = 0;
          for (let j = 0; j < p.length; j++) { const k = i - j, f = tp[k] * b[k].volume; if (tp[k] > tp[k - 1]) pos += f; else if (tp[k] < tp[k - 1]) neg += f; }
          out[i] = neg === 0 ? 100 : 100 - 100 / (1 + pos / neg);
        }
        return { v: out };
      } },
    { id: 'cmf', name: 'Chaikin Money Flow', short: 'CMF', group: 'Volume', pane: 'new', params: [len(20)],
      plots: [{ key: 'v', type: 'line', title: 'CMF', color: C.green }], levels: [0],
      calc(b, p) {
        const mfv = b.map((x) => x.high === x.low ? 0 : ((x.close - x.low) - (x.high - x.close)) / (x.high - x.low) * x.volume);
        const a = sma(mfv, p.length), v = sma(b.map((x) => x.volume), p.length);
        return { v: a.map((x, i) => x == null || !v[i] ? null : x / v[i]) };
      } },
    { id: 'willr', name: 'Williams %R', short: '%R', group: 'Momentum', pane: 'new', params: [len(14)],
      plots: [{ key: 'v', type: 'line', title: '%R', color: C.purple }], levels: [-20, -80], range: [-100, 0],
      calc: (b, p) => ({ v: stochOf(src(b, 'close'), b.map((x) => x.high), b.map((x) => x.low), p.length).map((v) => v == null ? null : v - 100) }) },
    { id: 'roc', name: 'Rate of Change', short: 'ROC', group: 'Momentum', pane: 'new', params: [len(9), SRC],
      plots: [{ key: 'v', type: 'line', title: 'ROC', color: C.orange }], levels: [0],
      calc: (b, p) => { const s = src(b, p.source); return { v: s.map((v, i) => i < p.length || !s[i - p.length] ? null : 100 * (v / s[i - p.length] - 1)) }; } },
    { id: 'mom', name: 'Momentum', short: 'Mom', group: 'Momentum', pane: 'new', params: [len(10), SRC],
      plots: [{ key: 'v', type: 'line', title: 'Mom', color: C.teal }], levels: [0],
      calc: (b, p) => { const s = src(b, p.source); return { v: s.map((v, i) => i < p.length ? null : v - s[i - p.length]) }; } },
    { id: 'aroon', name: 'Aroon', short: 'Aroon', group: 'Trend', pane: 'new', params: [len(14)],
      plots: [{ key: 'up', type: 'line', title: 'Up', color: C.green }, { key: 'dn', type: 'line', title: 'Down', color: C.red }], range: [0, 100],
      calc(b, p) {
        const up = N(b.length), dn = N(b.length), n = p.length;
        for (let i = n; i < b.length; i++) {
          let hi = i, lo = i;
          for (let j = i - n; j <= i; j++) { if (b[j].high >= b[hi].high) hi = j; if (b[j].low <= b[lo].low) lo = j; }
          up[i] = 100 * (n - (i - hi)) / n; dn[i] = 100 * (n - (i - lo)) / n;
        }
        return { up, dn };
      } },
    { id: 'delta', name: 'Taker Buy/Sell Delta', short: 'Delta', group: 'Volume', pane: 'new', params: [],
      plots: [{ key: 'v', type: 'hist', title: 'Delta', color: C.gray }, { key: 'cum', type: 'line', title: 'Cumulative', color: C.yellow, width: 1, scale: 'cum' }], levels: [0],
      calc(b) {
        let c = 0; const v = b.map((x) => 2 * x.takerBuy - x.volume);
        return { v, cum: v.map((d) => (c += d)), colors: { v: v.map((d) => d >= 0 ? '#3ccf91aa' : '#ff5c7aaa') } };
      } },
    { id: 'hv', name: 'Historical Volatility (annualised)', short: 'HV', group: 'Volatility', pane: 'new', params: [len(20)],
      plots: [{ key: 'v', type: 'line', title: 'HV %', color: C.orange }],
      calc(b, p, ctx) {
        const r = b.map((x, i) => i ? Math.log(x.close / b[i - 1].close) : null); r[0] = null;
        const sd = stdev(r.map((x) => x ?? 0), p.length);
        const iv = ctx && ctx.iv; const per = Math.sqrt((365 * 86400) / (iv ? iv.sec : 86400));
        return { v: sd.map((x, i) => i < p.length || x == null ? null : x * per * 100) };
      } },
  ];


  /* ---------- helpers for the extended set ---------- */
  /** carry-forward sample of sorted [{t,v}] onto bars (value known at or before bar close) */
  function sampleStep(bars, pts, iv, lagFree) {
    const out = N(bars.length); if (!pts || !pts.length) return out;
    let j = -1;
    for (let i = 0; i < bars.length; i++) {
      const edge = bars[i].time + (lagFree ? 0 : (iv ? iv.sec : 0)) - 1;
      while (j + 1 < pts.length && pts[j + 1].t <= edge) j++;
      if (j >= 0 && (i === 0 || pts[j].t >= bars[0].time - 3 * 86400)) out[i] = pts[j].v;
    }
    return out;
  }
  function linreg(a, n, offset = 0) {
    const out = N(a.length);
    for (let i = n - 1; i < a.length; i++) {
      let sx = 0, sy = 0, sxy = 0, sxx = 0, ok = true;
      for (let j = 0; j < n; j++) { const y = a[i - n + 1 + j]; if (y == null) { ok = false; break; } sx += j; sy += y; sxy += j * y; sxx += j * j; }
      if (!ok) continue;
      const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx), icpt = (sy - slope * sx) / n;
      out[i] = icpt + slope * (n - 1 - offset);
    }
    return out;
  }
  const NOFUT = 'Futures data';

  defs.push(
    /* ===== derivatives (live exchange data — better than chart-only platforms) ===== */
    { id: 'oi', name: 'Open Interest (futures)', short: 'OI', group: 'Derivatives', pane: 'new', fetchNote: NOFUT,
      params: [{ key: 'mode', label: 'Display', type: 'select', options: ['Value (USD)', 'Change per bar'], def: 'Value (USD)' }],
      plots: [{ key: 'v', type: 'line', title: 'OI', color: C.yellow }, { key: 'd', type: 'hist', title: 'ΔOI', color: C.gray }],
      async fetch({ symbol, iv, bars }) {
        const pm = await W.futures.perpFor(symbol); if (!pm) throw new Error('no perpetual futures for ' + symbol);
        const m = await W.futures.openInterest(pm.perp, Math.max(300, iv.sec), bars[0].time, Math.floor(Date.now() / 1000));
        if (!m.size) throw new Error('open interest blocked or empty');
        if (pm.mult !== 1) for (const [t, v] of m) if (typeof v === 'object') m.set(t, { coin: v.coin * pm.mult });
        return { pts: [...m.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v })) };
      },
      calc(b, p, ctx) {
        const raw = sampleStep(b, ctx.ext?.pts, ctx.iv);
        const v = raw.map((x, i) => x == null ? null : typeof x === 'object' ? x.coin * b[i].close : x);
        const d = v.map((x, i) => x == null || v[i - 1] == null ? null : x - v[i - 1]);
        const show = p.mode === 'Change per bar';
        return { v: show ? N(b.length) : v, d: show ? d : N(b.length), colors: { d: d.map((x) => x == null ? null : x >= 0 ? '#3ccf91aa' : '#ff5c7aaa') } };
      } },
    { id: 'funding', name: 'Funding Rate (futures)', short: 'Funding', group: 'Derivatives', pane: 'new', fetchNote: NOFUT,
      params: [{ key: 'mode', label: 'Display', type: 'select', options: ['Per interval %', 'Annualised %'], def: 'Per interval %' }],
      plots: [{ key: 'v', type: 'hist', title: 'Funding', color: C.gray }], levels: [0],
      format: { type: 'custom', formatter: (x) => x.toFixed(4) + '%', minMove: 0.0001 }, fmt: (x) => x.toFixed(4) + '%',
      async fetch({ symbol, bars }) {
        const pm = await W.futures.perpFor(symbol); if (!pm) throw new Error('no perpetual futures for ' + symbol);
        return { pts: await W.futures.funding(pm.perp, bars[0].time - 86400, Math.floor(Date.now() / 1000)) };
      },
      calc(b, p, ctx) {
        const ann = p.mode === 'Annualised %' ? 3 * 365 : 1;
        const v = sampleStep(b, ctx.ext?.pts, ctx.iv, true).map((x) => x == null ? null : x * 100 * ann);
        return { v, colors: { v: v.map((x) => x == null ? null : x >= 0 ? '#3ccf91' : '#ff5c7a') } };
      } },
    { id: 'lsr', name: 'Long/Short Ratio (futures accounts)', short: 'L/S', group: 'Derivatives', pane: 'new', fetchNote: NOFUT,
      params: [{ key: 'kind', label: 'Accounts', type: 'select', options: ['All accounts', 'Top traders'], def: 'All accounts' }],
      plots: [{ key: 'v', type: 'line', title: 'L/S', color: C.teal }], levels: [1],
      async fetch({ symbol, iv, params }) {
        const pm = await W.futures.perpFor(symbol); if (!pm) throw new Error('no perpetual futures for ' + symbol);
        return { pts: await W.futures.longShort(pm.perp, Math.max(300, iv.sec), params.kind === 'Top traders' ? 'top' : 'global') };
      },
      calc: (b, p, ctx) => ({ v: sampleStep(b, ctx.ext?.pts?.map((x) => ({ t: x.t, v: x.v })), ctx.iv) }) },

    /* ===== more classics ===== */
    { id: 'pivots', name: 'Pivot Points Standard', short: 'Pivots', group: 'Trend', pane: 'overlay', custom: 'pivots',
      params: [{ key: 'kind', label: 'Type', type: 'select', options: ['Traditional', 'Fibonacci', 'Camarilla', 'Woodie'], def: 'Traditional' },
        { key: 'tf', label: 'Pivot timeframe', type: 'select', options: ['Day', 'Week', 'Month'], def: 'Day' }, { key: 'back', label: 'Periods back', type: 'int', def: 15, min: 1, max: 200 }],
      plots: [],
      calc(b, p) {
        const key = (t) => { const d = new Date(t * 1000); return p.tf === 'Month' ? d.getUTCFullYear() * 12 + d.getUTCMonth() : p.tf === 'Week' ? Math.floor((t - 4 * 86400) / 604800) : Math.floor(t / 86400); };
        const groups = [];
        for (const x of b) { const k = key(x.time); const g = groups[groups.length - 1]; if (!g || g.k !== k) groups.push({ k, from: x.time, to: x.time, h: x.high, l: x.low, c: x.close, o: x.open }); else { g.h = Math.max(g.h, x.high); g.l = Math.min(g.l, x.low); g.c = x.close; g.to = x.time; } }
        const levels = [];
        for (let i = Math.max(1, groups.length - p.back); i < groups.length; i++) {
          const { h, l, c } = groups[i - 1], o = groups[i].o, r = h - l;
          let lv;
          if (p.kind === 'Fibonacci') { const P = (h + l + c) / 3; lv = { P, R1: P + 0.382 * r, R2: P + 0.618 * r, R3: P + r, S1: P - 0.382 * r, S2: P - 0.618 * r, S3: P - r }; }
          else if (p.kind === 'Camarilla') { lv = { P: (h + l + c) / 3, R1: c + r * 1.1 / 12, R2: c + r * 1.1 / 6, R3: c + r * 1.1 / 4, R4: c + r * 1.1 / 2, S1: c - r * 1.1 / 12, S2: c - r * 1.1 / 6, S3: c - r * 1.1 / 4, S4: c - r * 1.1 / 2 }; }
          else if (p.kind === 'Woodie') { const P = (h + l + 2 * o) / 4; lv = { P, R1: 2 * P - l, R2: P + r, S1: 2 * P - h, S2: P - r }; }
          else { const P = (h + l + c) / 3; lv = { P, R1: 2 * P - l, R2: P + r, R3: h + 2 * (P - l), S1: 2 * P - h, S2: P - r, S3: l - 2 * (h - P) }; }
          const next = groups[i + 1];
          levels.push({ from: groups[i].from, to: next ? next.from : groups[i].to + (groups[i].to - groups[i].from) * 0 + 1, lv });
        }
        return { levels };
      } },
    { id: 'zigzag', name: 'ZigZag', short: 'ZZ', group: 'Trend', pane: 'overlay', params: [{ key: 'dev', label: 'Deviation %', type: 'float', def: 5, step: 0.5, min: 0.1 }],
      plots: [{ key: 'v', type: 'line', title: 'ZigZag', color: C.yellow, width: 2 }],
      calc(b, p) {
        const piv = []; let dir = 0, ext = 0, ei = 0;
        for (let i = 0; i < b.length; i++) {
          if (!i) { ext = b[0].close; continue; }
          if (dir >= 0 && b[i].high > ext) { ext = b[i].high; ei = i; if (!dir) dir = 1; }
          if (dir <= 0 && b[i].low < ext) { ext = b[i].low; ei = i; if (!dir) dir = -1; }
          if (dir === 1 && b[i].low <= ext * (1 - p.dev / 100)) { piv.push([ei, ext]); dir = -1; ext = b[i].low; ei = i; }
          else if (dir === -1 && b[i].high >= ext * (1 + p.dev / 100)) { piv.push([ei, ext]); dir = 1; ext = b[i].high; ei = i; }
        }
        if (b.length) piv.push([ei, ext]);
        const v = N(b.length);
        for (let k = 1; k < piv.length; k++) { const [i0, p0] = piv[k - 1], [i1, p1] = piv[k]; for (let i = i0; i <= i1; i++) v[i] = p0 + (p1 - p0) * (i - i0) / Math.max(1, i1 - i0); }
        return { v };
      } },
    { id: 'linreg', name: 'Linear Regression Channel', short: 'LinReg', group: 'Trend', pane: 'overlay',
      params: [len(100), { key: 'dev', label: 'Deviation', type: 'float', def: 2, step: 0.1 }],
      plots: [{ key: 'm', type: 'line', title: 'Mid', color: C.blue, width: 1 }, { key: 'u', type: 'line', title: 'Upper', color: C.blue, width: 1, style: 2 }, { key: 'l', type: 'line', title: 'Lower', color: C.blue, width: 1, style: 2 }],
      fill: ['u', 'l', '#5b9cff10'],
      calc(b, p) {
        const n = Math.min(p.length, b.length), m = N(b.length), u = N(b.length), l = N(b.length);
        if (n < 3) return { m, u, l };
        const st = b.length - n; let sx = 0, sy = 0, sxy = 0, sxx = 0;
        for (let j = 0; j < n; j++) { const y = b[st + j].close; sx += j; sy += y; sxy += j * y; sxx += j * j; }
        const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx), ic = (sy - slope * sx) / n;
        let se = 0; for (let j = 0; j < n; j++) se += (b[st + j].close - (ic + slope * j)) ** 2;
        const sd = Math.sqrt(se / n);
        for (let j = 0; j < n; j++) { const v = ic + slope * j; m[st + j] = v; u[st + j] = v + p.dev * sd; l[st + j] = v - p.dev * sd; }
        return { m, u, l };
      } },
    { id: 'squeeze', name: 'Squeeze Momentum', short: 'SQZ', group: 'Volatility', pane: 'new',
      params: [{ key: 'bb', label: 'BB length', type: 'int', def: 20 }, { key: 'kc', label: 'KC length', type: 'int', def: 20 }, { key: 'mult', label: 'KC mult', type: 'float', def: 1.5, step: 0.1 }],
      plots: [{ key: 'v', type: 'hist', title: 'Momentum', color: C.gray }, { key: 'sq', type: 'dots', title: 'Squeeze', color: C.gray, width: 2 }],
      calc(b, p) {
        const c = src(b, 'close'), hi = b.map((x) => x.high), lo = b.map((x) => x.low);
        const bm = sma(c, p.bb), sd = stdev(c, p.bb), km = sma(c, p.kc), rng = sma(trueRange(b), p.kc);
        const hh = highest(hi, p.kc), ll = lowest(lo, p.kc);
        const dif = c.map((v, i) => hh[i] == null || km[i] == null ? null : v - ((hh[i] + ll[i]) / 2 + km[i]) / 2);
        const v = linreg(dif, p.kc);
        const on = c.map((_, i) => bm[i] == null || rng[i] == null ? null : (bm[i] - 2 * sd[i] > km[i] - p.mult * rng[i]) && (bm[i] + 2 * sd[i] < km[i] + p.mult * rng[i]));
        return { v, sq: v.map((x) => x == null ? null : 0),
          colors: { v: v.map((x, i) => x == null ? null : x >= 0 ? (v[i - 1] != null && x < v[i - 1] ? '#2a9d78' : '#3ccf91') : (v[i - 1] != null && x > v[i - 1] ? '#b53d55' : '#ff5c7a')),
            sq: on.map((x) => x == null ? null : x ? '#ff5c7a' : '#3ccf91') } };
      } },
    { id: 'tsi', name: 'True Strength Index', short: 'TSI', group: 'Momentum', pane: 'new',
      params: [{ key: 'long', label: 'Long', type: 'int', def: 25 }, { key: 'short', label: 'Short', type: 'int', def: 13 }, { key: 'sig', label: 'Signal', type: 'int', def: 13 }],
      plots: [{ key: 'v', type: 'line', title: 'TSI', color: C.blue }, { key: 's', type: 'line', title: 'Signal', color: C.red }], levels: [0],
      calc(b, p) {
        const c = src(b, 'close'), m = c.map((v, i) => i ? v - c[i - 1] : null), am = m.map((v) => v == null ? null : Math.abs(v));
        const n = ema(ema(m, p.long), p.short), d = ema(ema(am, p.long), p.short);
        const v = n.map((x, i) => x == null || !d[i] ? null : 100 * x / d[i]); return { v, s: ema(v, p.sig) };
      } },
    { id: 'fisher', name: 'Fisher Transform', short: 'Fisher', group: 'Momentum', pane: 'new', params: [len(9)],
      plots: [{ key: 'v', type: 'line', title: 'Fisher', color: C.blue }, { key: 't', type: 'line', title: 'Trigger', color: C.orange, width: 1 }], levels: [1.5, 0, -1.5],
      calc(b, p) {
        const hl = src(b, 'hl2'), hh = highest(hl, p.length), ll = lowest(hl, p.length), v = N(b.length);
        let val = 0, fish = 0;
        for (let i = 0; i < b.length; i++) {
          if (hh[i] == null) continue;
          val = W.clamp(0.66 * ((hl[i] - ll[i]) / Math.max(hh[i] - ll[i], 1e-12) - 0.5) + 0.67 * val, -0.999, 0.999);
          fish = 0.5 * Math.log((1 + val) / (1 - val)) + 0.5 * fish; v[i] = fish;
        }
        return { v, t: v.map((x, i) => i ? v[i - 1] : null) };
      } },
    { id: 'chop', name: 'Choppiness Index', short: 'CHOP', group: 'Volatility', pane: 'new', params: [len(14)],
      plots: [{ key: 'v', type: 'line', title: 'CHOP', color: C.teal }], levels: [61.8, 38.2], range: [0, 100],
      calc(b, p) {
        const tr = trueRange(b), hh = highest(b.map((x) => x.high), p.length), ll = lowest(b.map((x) => x.low), p.length);
        return { v: b.map((_, i) => { if (hh[i] == null) return null; let s = 0; for (let j = 0; j < p.length; j++) s += tr[i - j]; return 100 * Math.log10(s / Math.max(hh[i] - ll[i], 1e-12)) / Math.log10(p.length); }) };
      } },
    { id: 'alligator', name: 'Williams Alligator', short: 'Gator', group: 'Trend', pane: 'overlay', params: [],
      plots: [{ key: 'jaw', type: 'line', title: 'Jaw', color: C.blue, width: 1, shiftKey: 'j' }, { key: 'teeth', type: 'line', title: 'Teeth', color: C.red, width: 1, shiftKey: 't' }, { key: 'lips', type: 'line', title: 'Lips', color: C.green, width: 1, shiftKey: 'l' }],
      calc: (b) => { const h = src(b, 'hl2'); return { jaw: rma(h, 13), teeth: rma(h, 8), lips: rma(h, 5), shifts: { j: 8, t: 5, l: 3 } }; } },
    { id: 'env', name: 'Envelope', short: 'Env', group: 'Volatility', pane: 'overlay', params: [len(20), { key: 'pct', label: 'Percent', type: 'float', def: 5, step: 0.5 }, SRC],
      plots: [{ key: 'm', type: 'line', title: 'Basis', color: C.orange, width: 1 }, { key: 'u', type: 'line', title: 'Upper', color: C.blue, width: 1 }, { key: 'l', type: 'line', title: 'Lower', color: C.blue, width: 1 }],
      fill: ['u', 'l', '#5b9cff10'],
      calc: (b, p) => { const m = sma(src(b, p.source), p.length); return { m, u: m.map((v) => v == null ? null : v * (1 + p.pct / 100)), l: m.map((v) => v == null ? null : v * (1 - p.pct / 100)) }; } },
    { id: 'uo', name: 'Ultimate Oscillator', short: 'UO', group: 'Momentum', pane: 'new', params: [{ key: 'a', label: 'Fast', type: 'int', def: 7 }, { key: 'b', label: 'Middle', type: 'int', def: 14 }, { key: 'c', label: 'Slow', type: 'int', def: 28 }],
      plots: [{ key: 'v', type: 'line', title: 'UO', color: C.pink }], levels: [70, 30], range: [0, 100],
      calc(b, p) {
        const bp = b.map((x, i) => x.close - Math.min(x.low, i ? b[i - 1].close : x.low)), tr = trueRange(b);
        const avg = (n) => { const s1 = sma(bp, n), s2 = sma(tr, n); return s1.map((v, i) => v == null || !s2[i] ? null : v / s2[i]); };
        const A = avg(p.a), B = avg(p.b), Cc = avg(p.c);
        return { v: A.map((v, i) => v == null || B[i] == null || Cc[i] == null ? null : 100 * (4 * v + 2 * B[i] + Cc[i]) / 7) };
      } },
    { id: 'rvol', name: 'Relative Volume', short: 'RVOL', group: 'Volume', pane: 'new', params: [len(20)],
      plots: [{ key: 'v', type: 'hist', title: 'RVOL', color: C.gray }], levels: [1, 2],
      calc(b, p) { const vol = b.map((x) => x.volume), a = sma(vol, p.length); const v = vol.map((x, i) => i < p.length || !a[i - 1] ? null : x / a[i - 1]); return { v, colors: { v: v.map((x) => x == null ? null : x >= 2 ? '#f5c84c' : x >= 1 ? '#5b9cffaa' : '#8a93a666') } }; } },
  );

  const byId = new Map(defs.map((d) => [d.id, d]));
  const defaultsOf = (def) => Object.fromEntries(def.params.map((p) => [p.key, p.def]));

  W.indicators = { defs, byId, defaultsOf, sma, ema, rsiArr, atr };
})();
