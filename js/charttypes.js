/* Wick — time-independent chart types: Renko, Line Break, Kagi, Point & Figure, Range bars.
   Each transform turns raw candles into "bricks" with strictly increasing times so the chart engine can plot them. */
'use strict';

(() => {
  const atrOf = (bars, n = 14) => {
    if (bars.length < 2) return bars[0] ? bars[0].close * 0.01 : 1;
    const tr = []; for (let i = 1; i < bars.length; i++) { const b = bars[i], p = bars[i - 1]; tr.push(Math.max(b.high - b.low, Math.abs(b.high - p.close), Math.abs(b.low - p.close))); }
    const a = tr.slice(-Math.max(n * 10, 200)); return a.reduce((x, y) => x + y, 0) / a.length;
  };
  /** box size from options: {mode:'atr'|'pct'|'fixed', value} */
  function boxSize(bars, o) {
    const last = bars[bars.length - 1]?.close || 1;
    if (o.mode === 'fixed' && o.value > 0) return o.value;
    if (o.mode === 'pct') return last * (o.value || 1) / 100;
    return atrOf(bars, o.value || 14);
  }
  /** ensure unique, increasing times */
  function stamper() {
    let last = -Infinity;
    return (t) => { const v = t > last ? t : last + 1; last = v; return v; };
  }
  const mk = (time, open, close, high, low, src, first) => ({ time, open, close, high: high ?? Math.max(open, close), low: low ?? Math.min(open, close),
    volume: first ? src.volume : 0, quoteVolume: first ? src.quoteVolume : 0, takerBuy: first ? src.takerBuy : 0, trades: first ? src.trades : 0, srcTime: src.time });

  function renko(bars, o) {
    if (!bars.length) return [];
    const box = boxSize(bars, o.box || { mode: 'atr', value: 14 });
    const st = stamper(), out = [];
    let top = Math.round(bars[0].close / box) * box, bot = top, dir = 0;
    for (const b of bars) {
      let first = true;
      const src = o.wicks ? null : null; void src;
      while (b.close >= top + box) { const op = dir === -1 ? top : top; out.push(mk(st(b.time), op, op + box, null, null, b, first)); first = false; bot = op; top = op + box; dir = 1; }
      while (b.close <= bot - box) { const op = bot; out.push(mk(st(b.time), op, op - box, null, null, b, first)); first = false; top = op; bot = op - box; dir = -1; }
      if (first && out.length) { const l = out[out.length - 1]; l.volume += b.volume; l.quoteVolume += b.quoteVolume; l.takerBuy += b.takerBuy; }
    }
    return out;
  }

  function lineBreak(bars, o) {
    const n = o.lines || 3, st = stamper(), out = [];
    if (!bars.length) return out;
    out.push(mk(st(bars[0].time), bars[0].open, bars[0].close, null, null, bars[0], true));
    for (let i = 1; i < bars.length; i++) {
      const b = bars[i], last = out[out.length - 1], up = last.close >= last.open;
      const recent = out.slice(-n);
      const hi = Math.max(...recent.map((x) => Math.max(x.open, x.close))), lo = Math.min(...recent.map((x) => Math.min(x.open, x.close)));
      if (up ? b.close > last.close : b.close > hi) out.push(mk(st(b.time), up ? last.close : last.open, b.close, null, null, b, true));
      else if (up ? b.close < lo : b.close < last.close) out.push(mk(st(b.time), up ? last.open : last.close, b.close, null, null, b, true));
      else { last.volume += b.volume; last.quoteVolume += b.quoteVolume; last.takerBuy += b.takerBuy; }
    }
    return out;
  }

  /** Kagi → returned as candles whose body spans each kagi line (yang = thick/up, yin = thin/down) */
  function kagi(bars, o) {
    if (!bars.length) return [];
    const rev = (o.reversal || 1) / 100, st = stamper(), out = [];
    let start = bars[0].close, ext = start, dir = 0, cur = null;
    for (const b of bars) {
      const p = b.close;
      if (dir === 0) { if (Math.abs(p / start - 1) >= rev) { dir = p > start ? 1 : -1; ext = p; cur = mk(st(b.time), start, p, null, null, b, true); out.push(cur); } continue; }
      if ((dir === 1 && p > ext) || (dir === -1 && p < ext)) { ext = p; cur.close = p; cur.high = Math.max(cur.open, p); cur.low = Math.min(cur.open, p); cur.volume += b.volume; cur.takerBuy += b.takerBuy; cur.quoteVolume += b.quoteVolume; }
      else if ((dir === 1 && p <= ext * (1 - rev)) || (dir === -1 && p >= ext * (1 + rev))) { dir = -dir; cur = mk(st(b.time), ext, p, null, null, b, true); out.push(cur); ext = p; }
      else { cur.volume += b.volume; cur.takerBuy += b.takerBuy; cur.quoteVolume += b.quoteVolume; }
    }
    return out;
  }

  /** Point & Figure (high/low method) → X columns as up candles, O columns as down candles */
  function pnf(bars, o) {
    if (!bars.length) return [];
    const box = boxSize(bars, o.box || { mode: 'pct', value: 1 }), rv = o.reversal || 3, st = stamper(), out = [];
    const fl = (v) => Math.floor(v / box) * box, ce = (v) => Math.ceil(v / box) * box;
    let col = null;
    for (const b of bars) {
      if (!col) { col = { dir: 1, top: fl(b.high), bot: ce(b.low) }; if (col.top <= col.bot) col.top = col.bot + box; col.c = mk(st(b.time), col.bot, col.top, null, null, b, true); out.push(col.c); continue; }
      if (col.dir === 1) {
        if (fl(b.high) > col.top) { col.top = fl(b.high); }
        else if (ce(b.low) <= col.top - rv * box) { col = { dir: -1, top: col.top - box, bot: ce(b.low) }; col.c = mk(st(b.time), col.top, col.bot, null, null, b, true); out.push(col.c); continue; }
      } else {
        if (ce(b.low) < col.bot) { col.bot = ce(b.low); }
        else if (fl(b.high) >= col.bot + rv * box) { col = { dir: 1, bot: col.bot + box, top: fl(b.high) }; col.c = mk(st(b.time), col.bot, col.top, null, null, b, true); out.push(col.c); continue; }
      }
      const c = col.c;
      if (col.dir === 1) { c.open = col.bot; c.close = col.top; } else { c.open = col.top; c.close = col.bot; }
      c.high = Math.max(c.open, c.close); c.low = Math.min(c.open, c.close);
      c.volume += b.volume; c.takerBuy += b.takerBuy; c.quoteVolume += b.quoteVolume;
    }
    for (const c of out) c.box = box;
    return out;
  }

  /** Range bars: every bar has the same high-low range, built from an intrabar O→H→L→C / O→L→H→C path */
  function range(bars, o) {
    if (!bars.length) return [];
    const R = boxSize(bars, o.box || { mode: 'pct', value: 0.5 }), st = stamper(), out = [];
    let cur = null;
    const open = (p, src) => { cur = mk(st(src.time), p, p, p, p, src, !out.length || out[out.length - 1].srcTime !== src.time); out.push(cur); };
    for (const b of bars) {
      const path = b.close >= b.open ? [b.open, b.low, b.high, b.close] : [b.open, b.high, b.low, b.close];
      if (!cur) open(b.open, b);
      else { cur.volume += b.volume; cur.takerBuy += b.takerBuy; cur.quoteVolume += b.quoteVolume; }
      for (const p of path) {
        let guard = 0;
        while (guard++ < 500) {
          if (p > cur.low + R) { cur.high = cur.low + R; cur.close = cur.high; open(cur.close, b); cur.low = cur.high = cur.open; continue; }
          if (p < cur.high - R) { cur.low = cur.high - R; cur.close = cur.low; open(cur.close, b); cur.low = cur.high = cur.open; continue; }
          cur.high = Math.max(cur.high, p); cur.low = Math.min(cur.low, p); cur.close = p;
          break;
        }
      }
    }
    return out;
  }

  W.chartTypes = {
    transforms: { renko, linebreak: lineBreak, kagi, pnf, range },
    defaults: {
      renko: { box: { mode: 'atr', value: 14 } },
      linebreak: { lines: 3 },
      kagi: { reversal: 1 },
      pnf: { box: { mode: 'pct', value: 1 }, reversal: 3 },
      range: { box: { mode: 'pct', value: 0.5 } },
    },
  };
})();
