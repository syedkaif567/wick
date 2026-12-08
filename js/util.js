/* Wick — shared helpers */
'use strict';

const W = window.W = window.W || {};

/* ---------- storage ---------- */
W.store = {
  get(key, fallback) {
    try { const v = localStorage.getItem('wick.' + key); return v == null ? fallback : JSON.parse(v); }
    catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('wick.' + key, JSON.stringify(value)); } catch { /* quota / private mode */ }
  },
};

/* ---------- tiny event bus ---------- */
W.bus = (() => {
  const map = new Map();
  return {
    on(evt, fn) { if (!map.has(evt)) map.set(evt, new Set()); map.get(evt).add(fn); return () => map.get(evt).delete(fn); },
    emit(evt, payload) { const s = map.get(evt); if (s) for (const fn of [...s]) { try { fn(payload); } catch (e) { console.error(e); } } },
  };
})();

/* ---------- DOM ---------- */
W.$ = (sel, root = document) => root.querySelector(sel);
W.$$ = (sel, root = document) => [...root.querySelectorAll(sel)];
W.el = (tag, attrs = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else if (k === 'html') n.innerHTML = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
};
W.uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
W.clamp = (v, a, b) => Math.max(a, Math.min(b, v));
W.debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
/* run fn at most once per animation frame */
W.rafThrottle = (fn) => {
  let queued = false, lastArgs;
  return (...a) => { lastArgs = a; if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; fn(...lastArgs); }); };
};

/* ---------- intervals ---------- */
W.NATIVE = { '1s': 1, '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '2h': 7200, '4h': 14400,
  '6h': 21600, '8h': 28800, '12h': 43200, '1d': 86400, '3d': 259200, '1w': 604800, '1M': 2592000 };
const UNIT = { s: 1, m: 60, h: 3600, d: 86400, w: 604800, M: 2592000 };
const MONDAY_OFFSET = 4 * 86400; // epoch (1970-01-01) was a Thursday; Binance weeks start Monday

/** Parse "45m", "2d", "3M" → {code, sec, native, base, unit, n} or null */
W.parseInterval = (raw) => {
  const s = String(raw).trim().replace(/^(\d+)D$/, '$1d').replace(/^(\d+)W$/, '$1w').replace(/^(\d+)H$/, '$1h');
  const m = /^(\d+)(s|m|h|d|w|M)$/.exec(s);
  if (!m) return null;
  const n = +m[1], unit = m[2];
  if (!n) return null;
  const code = n + unit, sec = n * UNIT[unit];
  if (W.NATIVE[code]) return { code, sec, native: true, base: code, unit, n };
  // pick the largest native interval that divides the target cleanly
  let base = null;
  if (unit === 'M') base = '1M';
  else if (unit === 'w') base = '1w';
  else {
    for (const [c, bs] of Object.entries(W.NATIVE)) {
      if (c === '3d' || c === '1w' || c === '1M') continue;
      if (bs <= sec && sec % bs === 0) base = c;
    }
  }
  if (!base) return null;
  return { code, sec, native: false, base, unit, n };
};

/** start-of-bucket (unix sec) for a custom interval */
W.bucketStart = (t, iv) => {
  if (iv.unit === 'M') {
    const d = new Date(t * 1000);
    const idx = d.getUTCFullYear() * 12 + d.getUTCMonth();
    const b = idx - (((idx % iv.n) + iv.n) % iv.n);
    return Date.UTC(Math.floor(b / 12), b % 12, 1) / 1000;
  }
  if (iv.unit === 'w') return Math.floor((t - MONDAY_OFFSET) / iv.sec) * iv.sec + MONDAY_OFFSET;
  return Math.floor(t / iv.sec) * iv.sec;
};

/** time at which a bar that opened at `t` closes */
W.barClose = (t, iv) => {
  if (iv.unit === 'M') { const d = new Date(t * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + iv.n, 1) / 1000; }
  return t + iv.sec;
};

W.intervalLabel = (code) => {
  const m = /^(\d+)(s|m|h|d|w|M)$/.exec(code);
  if (!m) return code;
  const map = { s: 's', m: 'm', h: 'h', d: 'D', w: 'W', M: 'M' };
  return m[1] + map[m[2]];
};

/* ---------- formatting ---------- */
W.decimalsFromTick = (tick) => {
  if (!tick || tick >= 1) return 2;
  const s = String(tick).includes('e') ? tick.toFixed(12) : String(tick);
  const d = (s.split('.')[1] || '').replace(/0+$/, '').length;
  return W.clamp(d, 2, 10);
};
W.fmtPrice = (v, dec = 2) => {
  if (v == null || !isFinite(v)) return '—';
  return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
};
W.fmtCompact = (v) => {
  if (v == null || !isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e12) return (v / 1e12).toFixed(2) + 'T';
  if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return (v / 1e3).toFixed(2) + 'K';
  if (a >= 1) return v.toFixed(2);
  return v.toPrecision(3);
};
W.fmtPct = (v) => (v == null || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
W.autoDecimals = (p) => {
  if (!p) return 2;
  const a = Math.abs(p);
  if (a >= 1000) return 2; if (a >= 1) return 4; if (a >= 0.01) return 5; if (a >= 0.0001) return 7; return 9;
};

W.tz = () => (W.settings && W.settings.tz) || Intl.DateTimeFormat().resolvedOptions().timeZone;
const fmtCache = new Map();
W.dtf = (opts) => {
  const key = W.tz() + JSON.stringify(opts);
  if (!fmtCache.has(key)) fmtCache.set(key, new Intl.DateTimeFormat('en-GB', { timeZone: W.tz(), ...opts }));
  return fmtCache.get(key);
};
W.fmtDate = (sec) => W.dtf({ day: '2-digit', month: 'short', year: 'numeric' }).format(sec * 1000);
W.fmtDateTime = (sec, withSec) => W.dtf({ day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit', second: withSec ? '2-digit' : undefined, hour12: false }).format(sec * 1000);
W.ago = (sec) => {
  const d = Date.now() / 1000 - sec;
  const y = d / (365.25 * 86400);
  if (y >= 1) return y.toFixed(y >= 10 ? 0 : 1) + 'y';
  const mo = d / (30.44 * 86400);
  if (mo >= 1) return Math.floor(mo) + 'mo';
  const dd = d / 86400;
  if (dd >= 1) return Math.floor(dd) + 'd';
  return Math.max(1, Math.floor(d / 3600)) + 'h';
};
W.fmtDuration = (sec) => {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  const p = (x) => String(x).padStart(2, '0');
  if (d) return `${d}d ${p(h)}h`;
  if (h) return `${p(h)}:${p(m)}:${p(s)}`;
  return `${p(m)}:${p(s)}`;
};

/* ---------- binary search over sorted bar times ---------- */
W.bsearch = (bars, t) => {
  let lo = 0, hi = bars.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; const v = bars[mid].time; if (v === t) return mid; if (v < t) lo = mid + 1; else hi = mid - 1; }
  return -(lo + 1); // insertion point encoded
};

/* ---------- toast ---------- */
W.toast = (msg, kind = 'info', ms = 4000) => {
  const host = W.$('#toasts');
  if (!host) return;
  const t = W.el('div', { class: 'toast ' + kind }, msg);
  host.append(t);
  requestAnimationFrame(() => t.classList.add('in'));
  setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 250); }, ms);
};

/* ---------- beep (no audio file needed) ---------- */
W.beep = () => {
  try {
    const ctx = W._audio || (W._audio = new (window.AudioContext || window.webkitAudioContext)());
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(880, ctx.currentTime); o.frequency.setValueAtTime(1320, ctx.currentTime + 0.12);
    g.gain.setValueAtTime(0.0001, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
    o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.42);
  } catch { /* ignore */ }
};

/* ---------- css var reader ---------- */
W.cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
