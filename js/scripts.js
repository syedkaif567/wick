/* Wick — user scripts ("My scripts"): write your own indicators in JavaScript with Pine-style helpers.

   Scripts run inside a Web Worker sandbox: no network (fetch/XHR/WebSocket removed), no DOM, no access to the
   app's saved data, and a time limit so an infinite loop can't freeze the app.

   Script API (all series are plain arrays aligned to the chart's bars, null = no value):
     open high low close volume time hl2 hlc3 ohlc4   n (bar count)   bar_index
     input(label, default, options?)      → number / string / boolean (shows in the indicator's settings)
     indicator(name, { overlay: true })   → optional header (or use // @name and // @overlay comments)
     plot(series, title?, color?, { style: 'line'|'histogram'|'dots'|'step', width, colors: [...] })
     hline(price, color?)                 fill(plotA, plotB, color)
     signal(boolSeries, 'buy'|'sell'|{ position, shape, color, text }, text?)  → arrows on the price chart
     ta.sma ema wma rma hma vwma stdev highest lowest rsi macd bb atr tr change roc mom cci stoch obv vwap cum
        crossover crossunder cross pivothigh pivotlow barssince valuewhen supertrend
     series(i => …)  nz(x, v)  na(x)  add sub mul div (element-wise)
*/
'use strict';

(() => {
  /* ======================= worker source ======================= */
  const WORKER_SRC = String.raw`
'use strict';
for (const k of ['fetch','XMLHttpRequest','WebSocket','EventSource','importScripts','indexedDB','caches','BroadcastChannel','Worker','SharedWorker','WebTransport']) {
  try { Object.defineProperty(self, k, { value: undefined, writable: false, configurable: false }); } catch (e) { try { self[k] = undefined; } catch (e2) {} }
}
const N = (n) => new Array(n).fill(null);
let LEN = 0;
const isSeries = (x) => Array.isArray(x);
const at = (x, i) => isSeries(x) ? x[i] : x;
const num = (v) => (v == null || Number.isNaN(v) || !Number.isFinite(v)) ? null : v;
function series(fn) { const out = new Array(LEN); for (let i = 0; i < LEN; i++) { let v; try { v = fn(i); } catch (e) { throw e; } out[i] = v === undefined ? null : v; } return out; }
const op = (f) => (a, b) => series((i) => { const x = at(a, i), y = at(b, i); return x == null || y == null ? null : f(x, y); });
const add = op((x, y) => x + y), sub = op((x, y) => x - y), mul = op((x, y) => x * y), div = op((x, y) => y === 0 ? null : x / y);
const nz = (x, v = 0) => isSeries(x) ? x.map((q) => q == null || Number.isNaN(q) ? v : q) : (x == null || Number.isNaN(x) ? v : x);
const na = (x) => x == null || Number.isNaN(x);
const src = (s) => isSeries(s) ? s : series(() => s);

const ta = {
  sma(s, n) { s = src(s); const o = N(LEN); let sum = 0, c = 0; for (let i = 0; i < LEN; i++) { const v = s[i]; if (v != null) { sum += v; c++; } if (i >= n && s[i - n] != null) { sum -= s[i - n]; c--; } if (i >= n - 1 && c === n) o[i] = sum / n; } return o; },
  ema(s, n, alpha) { s = src(s); const o = N(LEN), k = alpha ?? 2 / (n + 1); let prev = null, seed = 0, seen = 0; for (let i = 0; i < LEN; i++) { const v = s[i]; if (v == null) continue; if (prev == null) { seed += v; seen++; if (seen === n) { prev = seed / n; o[i] = prev; } continue; } prev = v * k + prev * (1 - k); o[i] = prev; } return o; },
  rma(s, n) { return ta.ema(s, n, 1 / n); },
  wma(s, n) { s = src(s); const o = N(LEN), d = n * (n + 1) / 2; for (let i = n - 1; i < LEN; i++) { let t = 0, ok = true; for (let j = 0; j < n; j++) { const v = s[i - j]; if (v == null) { ok = false; break; } t += v * (n - j); } if (ok) o[i] = t / d; } return o; },
  hma(s, n) { const a = ta.wma(s, Math.round(n / 2)), b = ta.wma(s, n); return ta.wma(series((i) => a[i] == null || b[i] == null ? null : 2 * a[i] - b[i]), Math.round(Math.sqrt(n))); },
  vwma(s, n) { s = src(s); const pv = ta.sma(series((i) => s[i] == null ? null : s[i] * volume[i]), n), v = ta.sma(volume, n); return series((i) => pv[i] == null || !v[i] ? null : pv[i] / v[i]); },
  stdev(s, n) { s = src(s); const m = ta.sma(s, n), o = N(LEN); for (let i = n - 1; i < LEN; i++) { if (m[i] == null) continue; let t = 0; for (let j = 0; j < n; j++) t += (s[i - j] - m[i]) ** 2; o[i] = Math.sqrt(t / n); } return o; },
  highest(s, n = 14) { if (typeof s === 'number') { n = s; s = high; } s = src(s); const o = N(LEN); for (let i = n - 1; i < LEN; i++) { let h = -Infinity; for (let j = 0; j < n; j++) if (s[i - j] != null) h = Math.max(h, s[i - j]); o[i] = h === -Infinity ? null : h; } return o; },
  lowest(s, n = 14) { if (typeof s === 'number') { n = s; s = low; } s = src(s); const o = N(LEN); for (let i = n - 1; i < LEN; i++) { let l = Infinity; for (let j = 0; j < n; j++) if (s[i - j] != null) l = Math.min(l, s[i - j]); o[i] = l === Infinity ? null : l; } return o; },
  tr() { return series((i) => i === 0 ? high[i] - low[i] : Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]))); },
  atr(n = 14) { return ta.rma(ta.tr(), n); },
  change(s, n = 1) { s = src(s); return series((i) => i < n || s[i] == null || s[i - n] == null ? null : s[i] - s[i - n]); },
  mom(s, n = 10) { return ta.change(s, n); },
  roc(s, n = 9) { s = src(s); return series((i) => i < n || !s[i - n] || s[i] == null ? null : 100 * (s[i] / s[i - n] - 1)); },
  rsi(s, n = 14) { s = src(s); const g = series((i) => i === 0 || s[i] == null || s[i - 1] == null ? (i === 0 ? null : 0) : Math.max(s[i] - s[i - 1], 0)); const l = series((i) => i === 0 || s[i] == null || s[i - 1] == null ? (i === 0 ? null : 0) : Math.max(s[i - 1] - s[i], 0)); const ag = ta.rma(g, n), al = ta.rma(l, n); return series((i) => ag[i] == null || al[i] == null ? null : al[i] === 0 ? 100 : 100 - 100 / (1 + ag[i] / al[i])); },
  macd(s, fast = 12, slow = 26, sig = 9) { const m = sub(ta.ema(s, fast), ta.ema(s, slow)), sg = ta.ema(m, sig); return { macd: m, signal: sg, hist: sub(m, sg) }; },
  bb(s, n = 20, mult = 2) { const m = ta.sma(s, n), sd = ta.stdev(s, n); return { basis: m, upper: series((i) => m[i] == null ? null : m[i] + mult * sd[i]), lower: series((i) => m[i] == null ? null : m[i] - mult * sd[i]) }; },
  cci(n = 20) { const tp = hlc3, m = ta.sma(tp, n), o = N(LEN); for (let i = n - 1; i < LEN; i++) { let md = 0; for (let j = 0; j < n; j++) md += Math.abs(tp[i - j] - m[i]); md /= n; o[i] = md ? (tp[i] - m[i]) / (0.015 * md) : 0; } return o; },
  stoch(n = 14, smoothK = 3, smoothD = 3) { const hh = ta.highest(high, n), ll = ta.lowest(low, n); const raw = series((i) => hh[i] == null ? null : hh[i] === ll[i] ? 50 : 100 * (close[i] - ll[i]) / (hh[i] - ll[i])); const k = ta.sma(raw, smoothK); return { k, d: ta.sma(k, smoothD) }; },
  obv() { let o = 0; return series((i) => { if (i) o += close[i] > close[i - 1] ? volume[i] : close[i] < close[i - 1] ? -volume[i] : 0; return o; }); },
  cum(s) { s = src(s); let t = 0; return series((i) => (t += s[i] || 0)); },
  vwap() { let key = null, pv = 0, v = 0; return series((i) => { const k = Math.floor(time[i] / 86400); if (k !== key) { key = k; pv = 0; v = 0; } pv += hlc3[i] * volume[i]; v += volume[i]; return v ? pv / v : null; }); },
  crossover(a, b) { return series((i) => i > 0 && at(a, i) != null && at(b, i) != null && at(a, i - 1) != null && at(b, i - 1) != null && at(a, i) > at(b, i) && at(a, i - 1) <= at(b, i - 1)); },
  crossunder(a, b) { return series((i) => i > 0 && at(a, i) != null && at(b, i) != null && at(a, i - 1) != null && at(b, i - 1) != null && at(a, i) < at(b, i) && at(a, i - 1) >= at(b, i - 1)); },
  cross(a, b) { const u = ta.crossover(a, b), d = ta.crossunder(a, b); return series((i) => u[i] || d[i]); },
  pivothigh(s, left = 5, right = 5) { s = src(s); return series((i) => { const c = i - right; if (c - left < 0) return null; const v = s[c]; for (let k = 1; k <= left; k++) if (s[c - k] >= v) return null; for (let k = 1; k <= right; k++) if (s[c + k] > v) return null; return v; }); },
  pivotlow(s, left = 5, right = 5) { s = src(s); return series((i) => { const c = i - right; if (c - left < 0) return null; const v = s[c]; for (let k = 1; k <= left; k++) if (s[c - k] <= v) return null; for (let k = 1; k <= right; k++) if (s[c + k] < v) return null; return v; }); },
  barssince(cond) { let last = null; return series((i) => { if (cond[i]) last = i; return last == null ? null : i - last; }); },
  valuewhen(cond, s, occ = 0) { s = src(s); const hits = []; return series((i) => { if (cond[i]) hits.push(s[i]); return hits.length > occ ? hits[hits.length - 1 - occ] : null; }); },
  supertrend(factor = 3, n = 10) { const a = ta.atr(n), line = N(LEN), dir = N(LEN); let up = null, dn = null, d = 1; for (let i = 0; i < LEN; i++) { if (a[i] == null) continue; const m = hl2[i], bu = m + factor * a[i], bl = m - factor * a[i]; const pc = i ? close[i - 1] : close[i]; const nu = up == null || bu < up || pc > up ? bu : up; const nl = dn == null || bl > dn || pc < dn ? bl : dn; if (up != null) { if (d === -1 && close[i] > up) d = 1; else if (d === 1 && close[i] < dn) d = -1; } up = nu; dn = nl; line[i] = d === 1 ? dn : up; dir[i] = d; } return { line, dir }; },
};

let open, high, low, close, volume, time, hl2, hlc3, ohlc4, bar_index;
let PLOTS, HLINES, FILLS, MARKS, INPUTS, META, PARAMS;
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'input';
function input(label, def, opts) {
  const key = slug(label);
  let spec = { key, label: String(label), def };
  if (Array.isArray(opts)) spec.options = opts.map(String);
  else if (opts && typeof opts === 'object') Object.assign(spec, opts);
  spec.type = spec.options ? 'select' : typeof def === 'boolean' ? 'bool' : typeof def === 'string' ? 'text' : Number.isInteger(def) && !(spec.step && spec.step % 1) ? 'int' : 'float';
  if (!INPUTS.some((x) => x.key === key)) INPUTS.push(spec);
  const v = PARAMS[key];
  if (v === undefined || v === null || v === '') return def;
  if (spec.type === 'int' || spec.type === 'float') return Number(v);
  if (spec.type === 'bool') return v === true || v === 'true';
  return v;
}
input.int = (l, d, o) => input(l, Math.round(d), o);
input.float = (l, d, o) => input(l, d, Object.assign({ step: 0.1 }, o || {}));
input.bool = (l, d) => input(l, !!d);
input.string = (l, d, o) => input(l, String(d), o);
input.source = (l, d = 'close') => { const s = input(l, d, ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4']); return { close, open, high, low, hl2, hlc3, ohlc4 }[s] || close; };
function indicator(name, opts = {}) { META.name = name; if ('overlay' in opts) META.overlay = !!opts.overlay; }
const PALETTE = ['#5b9cff', '#ff9f43', '#b67cff', '#2ed3b7', '#ff5c7a', '#f5c84c', '#3ccf91', '#ff7ac6'];
function plot(s, title, color, opts = {}) {
  if (!isSeries(s)) s = series(() => s);
  if (s.length !== LEN) throw new Error('plot(): series length ' + s.length + ' does not match bars (' + LEN + ')');
  const key = 'p' + PLOTS.length;
  PLOTS.push({ key, title: title || 'Plot ' + (PLOTS.length + 1), color: color || PALETTE[PLOTS.length % PALETTE.length], type: opts.style === 'histogram' ? 'hist' : opts.style === 'dots' || opts.style === 'circles' ? 'dots' : opts.style === 'step' ? 'step' : 'line', width: opts.width || (opts.style === 'histogram' ? 1 : 2),
    values: s.map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : num(v))), colors: Array.isArray(opts.colors) ? opts.colors.map((c) => c || null) : null });
  return key;
}
function hline(price, color) { HLINES.push({ value: Number(price), color: color || null }); }
function fill(a, b, color) { FILLS.push([a, b, color || '#5b9cff1a']); }
function signal(cond, kind = 'buy', text) {
  const o = typeof kind === 'object' ? kind : kind === 'sell' ? { position: 'aboveBar', shape: 'arrowDown', color: '#ff5c7a' } : { position: 'belowBar', shape: 'arrowUp', color: '#3ccf91' };
  const t = text ?? o.text ?? (typeof kind === 'string' ? kind.toUpperCase() : '');
  for (let i = 0; i < LEN; i++) if (isSeries(cond) ? cond[i] : cond) MARKS.push({ i, position: o.position || 'belowBar', shape: o.shape || 'circle', color: o.color || '#f5c84c', text: t });
}
const plotshape = signal;

self.onmessage = (e) => {
  const { id, code, d, params } = e.data;
  const t0 = performance.now();
  LEN = d.c.length;
  open = Array.from(d.o); high = Array.from(d.h); low = Array.from(d.l); close = Array.from(d.c); volume = Array.from(d.v); time = Array.from(d.t);
  hl2 = series((i) => (high[i] + low[i]) / 2); hlc3 = series((i) => (high[i] + low[i] + close[i]) / 3); ohlc4 = series((i) => (open[i] + high[i] + low[i] + close[i]) / 4);
  bar_index = series((i) => i);
  PLOTS = []; HLINES = []; FILLS = []; MARKS = []; INPUTS = []; META = {}; PARAMS = params || {};
  try {
    const fn = new Function('open', 'high', 'low', 'close', 'volume', 'time', 'hl2', 'hlc3', 'ohlc4', 'n', 'bar_index', 'ta', 'input', 'indicator', 'plot', 'hline', 'fill', 'signal', 'plotshape', 'series', 'nz', 'na', 'add', 'sub', 'mul', 'div', '"use strict";\n' + code);
    fn(open, high, low, close, volume, time, hl2, hlc3, ohlc4, LEN, bar_index, ta, input, indicator, plot, hline, fill, signal, plotshape, series, nz, na, add, sub, mul, div);
    self.postMessage({ id, ok: true, plots: PLOTS, hlines: HLINES, fills: FILLS, marks: MARKS.slice(-2000), inputs: INPUTS, meta: META, ms: Math.round(performance.now() - t0) });
  } catch (err) {
    const m = /<anonymous>:(\d+):(\d+)/.exec(String(err && err.stack || ''));
    self.postMessage({ id, ok: false, error: String(err && err.message || err), name: err && err.name, line: m ? Math.max(1, +m[1] - 3) : null, inputs: INPUTS, meta: META });
  }
};`;

  /* ======================= runner (main thread) ======================= */
  let worker = null, seq = 0;
  const jobs = new Map();
  function getWorker() {
    if (worker) return worker;
    worker = new Worker(URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' })));
    worker.onmessage = (e) => { const j = jobs.get(e.data.id); if (!j) return; jobs.delete(e.data.id); clearTimeout(j.timer); j.resolve(e.data); };
    worker.onerror = (e) => { e.preventDefault(); for (const [id, j] of jobs) { clearTimeout(j.timer); j.resolve({ id, ok: false, error: e.message || 'Script worker error' }); } jobs.clear(); };
    return worker;
  }
  function run(code, bars, params, timeout = 3000) {
    const n = bars.length;
    const d = { o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n), t: new Float64Array(n) };
    for (let i = 0; i < n; i++) { const b = bars[i]; d.o[i] = b.open; d.h[i] = b.high; d.l[i] = b.low; d.c[i] = b.close; d.v[i] = b.volume || 0; d.t[i] = b.time; }
    return new Promise((resolve) => submit({ code, d, params, timeout, resolve }));
  }
  function submit(job) {
    const id = ++seq;
    job.timer = setTimeout(() => {
      // runaway script: kill the worker so the app stays responsive, then re-run the innocent jobs on a fresh one
      jobs.delete(id); try { worker.terminate(); } catch { /* */ } worker = null;
      const others = [...jobs.values()]; jobs.clear();
      for (const j of others) { clearTimeout(j.timer); submit(j); }
      job.resolve({ id, ok: false, error: `Script took longer than ${job.timeout / 1000}s and was stopped (infinite loop?)` });
    }, job.timeout);
    jobs.set(id, job);
    getWorker().postMessage({ id, code: job.code, d: job.d, params: job.params });
  }

  /* ======================= storage + indicator registration ======================= */
  let scripts = W.store.get('scripts', []);
  const save = () => W.store.set('scripts', scripts);
  const headerMeta = (code) => ({
    name: (/^\s*\/\/\s*@name\s+(.+)$/m.exec(code) || [])[1]?.trim(),
    overlay: (() => { const m = /^\s*\/\/\s*@overlay\s+(true|false)/m.exec(code); return m ? m[1] === 'true' : undefined; })(),
  });

  function register(s) {
    const id = 'script:' + s.id;
    const def = {
      id, name: s.name, short: s.name.length > 22 ? s.name.slice(0, 21) + '…' : s.name, group: 'My scripts', pane: s.overlay ? 'overlay' : 'new',
      script: s.id, live: true, anySymbol: true, fetchNote: 'Script error',
      params: (s.inputs || []).map((x) => ({ ...x })),
      plots: (s.plots || []).map((p) => ({ key: p.key, type: p.type, title: p.title, color: p.color, width: p.width })),
      levels: (s.hlines || []).map((h) => h.value),
      fill: s.fills && s.fills[0] ? s.fills[0] : undefined,
      async fetch({ bars, params }) {
        const cur = scripts.find((x) => x.id === s.id); if (!cur) throw new Error('script deleted');
        const r = await run(cur.code, bars, params);
        if (!r.ok) return { error: (r.line ? `line ${r.line}: ` : '') + r.error };
        const values = {}, colors = {};
        for (const p of r.plots) { values[p.key] = p.values; if (p.colors) colors[p.key] = p.colors; }
        const markers = r.marks.filter((m) => bars[m.i]).map((m) => ({ time: bars[m.i].time, position: m.position, shape: m.shape, color: m.color, text: m.text }));
        return { values, colors, markers, len: bars.length, ms: r.ms };
      },
      calc(b, p, ctx) {
        const e = ctx.ext;
        if (!e || e.error || !e.values) return {};
        return { ...e.values, colors: e.colors };
      },
    };
    const i = W.indicators.defs.findIndex((d) => d.id === id);
    if (i >= 0) W.indicators.defs[i] = def; else W.indicators.defs.push(def);
    W.indicators.byId.set(id, def);
    return def;
  }
  scripts.forEach(register);

  /** refresh every chart that uses this script (structure may have changed) */
  function refreshCharts(s) {
    const id = 'script:' + s.id, def = W.indicators.byId.get(id);
    for (const c of W.app.charts) {
      for (const ind of c.indicators) {
        if (ind.id !== id) continue;
        ind.style = W.indicatorStyleFor(def, ind.style); // keeps your colours for plots that still exist
        const known = new Set(def.params.map((x) => x.key));
        ind.params = { ...W.indicators.defaultsOf(def), ...Object.fromEntries(Object.entries(ind.params).filter(([k]) => known.has(k))) };
        ind.ext = null; ind.extKey = null;
      }
      if (c.indicators.some((x) => x.id === id)) { c.rebuildSeries(); c.legendBuilt = false; c.updateLegend(); }
    }
  }

  /* ======================= examples ======================= */
  const EXAMPLES = {
    'EMA cross with buy/sell signals': `// @name EMA Cross Signals
// @overlay true
const fastLen = input('Fast EMA', 9)
const slowLen = input('Slow EMA', 21)

const fast = ta.ema(close, fastLen)
const slow = ta.ema(close, slowLen)

plot(fast, 'Fast', '#f5c84c')
plot(slow, 'Slow', '#5b9cff')

signal(ta.crossover(fast, slow), 'buy')
signal(ta.crossunder(fast, slow), 'sell')`,
    'RSI with overbought / oversold': `// @name My RSI
// @overlay false
const len = input('Length', 14)
const ob = input('Overbought', 70)
const os = input('Oversold', 30)

const r = ta.rsi(close, len)
// colour each bar: red when overbought, green when oversold
const colors = r.map(v => v == null ? null : v > ob ? '#ff5c7a' : v < os ? '#3ccf91' : '#b67cff')
plot(r, 'RSI', '#b67cff', { colors })
hline(ob, '#ff5c7a')
hline(os, '#3ccf91')`,
    'Bollinger squeeze (bands + fill)': `// @name BB Squeeze
// @overlay true
const len = input('Length', 20)
const mult = input('StdDev', 2, { step: 0.1 })

const b = ta.bb(close, len, mult)
const up = plot(b.upper, 'Upper', '#5b9cff', { width: 1 })
const lo = plot(b.lower, 'Lower', '#5b9cff', { width: 1 })
plot(b.basis, 'Basis', '#ff9f43', { width: 1 })
fill(up, lo, '#5b9cff1a')

// bandwidth at its lowest in 120 bars = squeeze
const width = series(i => b.upper[i] == null ? null : (b.upper[i] - b.lower[i]) / b.basis[i])
const minW = ta.lowest(width, 120)
signal(series(i => width[i] != null && width[i] === minW[i]), { position: 'aboveBar', shape: 'circle', color: '#f5c84c', text: 'SQZ' })`,
    'Volume spike histogram': `// @name Volume Spikes
// @overlay false
const len = input('Average length', 20)
const k = input('Spike = x times average', 2.5, { step: 0.5 })

const avg = ta.sma(volume, len)
const colors = volume.map((v, i) => avg[i] && v > avg[i] * k ? '#f5c84c' : close[i] >= open[i] ? '#3ccf9188' : '#ff5c7a88')
plot(volume, 'Volume', '#8a93a6', { style: 'histogram', colors })
plot(avg, 'Average', '#5b9cff', { width: 1 })`,
    'Blank script': `// @name My indicator
// @overlay true
// Series you can use: open, high, low, close, volume, time, hl2, hlc3, ohlc4
const len = input('Length', 20)

plot(ta.sma(close, len), 'SMA')`,
  };

  const REFERENCE = [
    ['Series', 'open high low close volume time hl2 hlc3 ohlc4 · n = bar count · close[i] = value at bar i'],
    ['input(label, default, options?)', "Number, text, true/false or list: input('Mode', 'fast', ['fast','slow'])"],
    ['plot(series, title, color, opts)', "opts: { style: 'line'|'histogram'|'dots'|'step', width, colors: [per-bar colours] } → returns an id for fill()"],
    ['hline(price, color)', 'Horizontal level (in its own pane)'],
    ['fill(plotA, plotB, color)', 'Shade between two plots'],
    ['signal(cond, "buy"|"sell", text)', 'Arrows on the price chart where cond is true'],
    ['ta.sma ema wma rma hma vwma', '(series, length)'],
    ['ta.rsi cci atr stdev roc mom change', 'Oscillators & volatility'],
    ['ta.macd(s,12,26,9)', '→ { macd, signal, hist }'],
    ['ta.bb(s,20,2)', '→ { upper, basis, lower }'],
    ['ta.stoch(14,3,3)', '→ { k, d }'],
    ['ta.supertrend(3,10)', '→ { line, dir }'],
    ['ta.highest lowest(s, n)', 'Rolling max / min'],
    ['ta.crossover crossunder cross', '(a, b) → true/false series'],
    ['ta.pivothigh pivotlow(s, l, r)', 'Pivot value on the confirming bar'],
    ['ta.barssince valuewhen', '(cond) / (cond, series, n)'],
    ['ta.obv vwap cum tr', 'Volume & cumulative'],
    ['series(i => …)', 'Build any series bar by bar'],
    ['nz(x, 0) · na(x)', 'Replace / test missing values'],
  ];

  /* ======================= editor ======================= */
  function openEditor(scriptId, chart, msg) {
    const app = W.app, el = W.el;
    const target = chart || app.active;
    const existing = scripts.find((x) => x.id === scriptId);
    let code = existing ? existing.code : EXAMPLES['EMA cross with buy/sell signals'];
    const name = el('input', { class: 'se-name', value: existing ? existing.name : '', placeholder: 'Script name (or // @name in the code)' });
    const overlay = el('input', { type: 'checkbox', checked: existing ? existing.overlay : true });
    const ta = el('textarea', { class: 'se-code', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', wrap: 'off' });
    ta.value = code;
    const gutter = el('div', { class: 'se-gutter' });
    const status = el('div', { class: 'se-status' }, 'Ctrl+Enter = save & apply · Tab = indent');
    const examples = el('select', { class: 'se-ex', title: 'Load an example' }, el('option', { value: '' }, 'Examples…'), ...Object.keys(EXAMPLES).map((k) => el('option', { value: k }, k)));
    const ref = el('div', { class: 'se-ref' }, el('h4', {}, 'Reference'), ...REFERENCE.map(([a, b]) => el('div', { class: 'se-ref-row' }, el('code', {}, a), el('span', {}, b))),
      el('p', { class: 'hint' }, 'Got a TradingView Pine script? Paste it to Claude and ask for a Wick version. Scripts run in a sandbox with no internet access.'));
    let errLine = null;
    const renderGutter = () => {
      const lines = ta.value.split('\n').length;
      let html = ''; for (let i = 1; i <= lines; i++) html += `<div${i === errLine ? ' class="err"' : ''}>${i}</div>`;
      gutter.innerHTML = html; gutter.scrollTop = ta.scrollTop;
    };
    ta.addEventListener('input', () => { errLine = null; renderGutter(); });
    ta.addEventListener('scroll', () => { gutter.scrollTop = ta.scrollTop; });
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Tab') { e.preventDefault(); const s = ta.selectionStart, en = ta.selectionEnd; ta.setRangeText('  ', s, en, 'end'); renderGutter(); }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) { e.preventDefault(); apply(true); }
      if (e.key === 'Escape') app.closeModal();
    });
    name.addEventListener('keydown', (e) => e.stopPropagation());
    examples.addEventListener('change', () => {
      if (!examples.value) return;
      if (ta.value.trim() && ta.value !== code && !confirm('Replace the current code with this example?')) { examples.value = ''; return; }
      ta.value = EXAMPLES[examples.value]; code = ta.value; examples.value = ''; name.value = ''; renderGutter(); test();
    });
    const setStatus = (msg, kind) => { status.textContent = msg; status.className = 'se-status ' + (kind || ''); };

    async function test() {
      const bars = target?.bars || [];
      if (!bars.length) { setStatus('Open a chart with data to test the script.', 'warn'); return null; }
      setStatus('Running…');
      const r = await run(ta.value, bars, {});
      if (!r.ok) { errLine = r.line; renderGutter(); setStatus(`✗ ${r.line ? 'Line ' + r.line + ': ' : ''}${r.error}`, 'err'); return r; }
      errLine = null; renderGutter();
      setStatus(`✓ Runs on ${target.symbolName()} ${W.intervalLabel(target.interval)} · ${r.plots.length} plot${r.plots.length === 1 ? '' : 's'}, ${r.inputs.length} input${r.inputs.length === 1 ? '' : 's'}${r.marks.length ? ', ' + r.marks.length + ' signals' : ''} · ${r.ms} ms`, 'ok');
      return r;
    }
    async function apply(addToChart) {
      const r = await test();
      if (!r || !r.ok) return;
      const hm = headerMeta(ta.value);
      const nm = name.value.trim() || r.meta.name || hm.name || 'My script';
      const ov = r.meta.overlay ?? hm.overlay ?? overlay.checked;
      overlay.checked = ov; name.value = nm;
      const rec = existing || { id: W.uid() };
      Object.assign(rec, { name: nm, code: ta.value, overlay: ov, updated: Date.now(),
        inputs: r.inputs.map((x) => ({ key: x.key, label: x.label, type: x.type, def: x.def, options: x.options, min: x.min, max: x.max, step: x.step })),
        plots: r.plots.map((p) => ({ key: p.key, title: p.title, color: p.color, type: p.type, width: p.width })),
        hlines: r.hlines, fills: r.fills.slice(0, 1) });
      if (!existing) scripts.push(rec);
      save(); register(rec); refreshCharts(rec);
      const id = 'script:' + rec.id;
      if (addToChart && target && !target.indicators.some((x) => x.id === id)) target.addIndicator(id);
      W.toast(`Saved "${nm}"${addToChart ? ' and applied to the chart' : ''}`, 'ok');
      if (!existing) { app.closeModal(); openEditor(rec.id, target, `✓ Saved "${nm}"${addToChart ? ' and added to the chart' : ''}. Keep editing; Ctrl+Enter updates the chart.`); }
      else setStatus(`✓ Saved${addToChart ? ' and updated on the chart' : ''} · ${r.plots.length} plots, ${r.inputs.length} inputs · ${r.ms} ms`, 'ok');
    }

    const box = app.modal(existing ? 'Edit script · ' + existing.name : 'New script', el('div', { class: 'se' },
      el('div', { class: 'se-top' }, name, el('label', { class: 'chk', title: 'Draw on the price chart instead of its own pane' }, overlay, el('span', {}, 'On price chart')), examples,
        el('div', { class: 'grow' }),
        el('button', { class: 'btn small', onclick: () => test() }, 'Test'),
        el('button', { class: 'btn small', onclick: () => apply(false) }, 'Save'),
        el('button', { class: 'btn small primary', onclick: () => apply(true) }, existing ? 'Save & update chart' : 'Save & add to chart')),
      el('div', { class: 'se-body' }, el('div', { class: 'se-editor' }, gutter, ta), ref),
      status), { wide: true });
    box.classList.add('se-modal');
    renderGutter(); ta.focus();
    if (msg) setStatus(msg, 'ok');
  }

  function remove(id) {
    const s = scripts.find((x) => x.id === id); if (!s) return;
    if (!confirm(`Delete script "${s.name}"? It will also be removed from your charts.`)) return;
    for (const c of W.app.charts) for (const ind of [...c.indicators]) if (ind.id === 'script:' + id) c.removeIndicator(ind.uid);
    scripts = scripts.filter((x) => x.id !== id); save();
    W.indicators.byId.delete('script:' + id);
    const i = W.indicators.defs.findIndex((d) => d.id === 'script:' + id); if (i >= 0) W.indicators.defs.splice(i, 1);
  }

  W.scripts = { list: () => scripts, openEditor, remove, run, EXAMPLES };
})();
