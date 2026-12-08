/* Wick — Liquidation heatmap + Liquidation map (estimated liquidation levels) with live real liquidations.

   Model: every bar, new open interest (ΔOI > 0) is split into longs/shorts by the taker-buy share and spread across
   leverage tiers; each tier's liquidation price becomes a level. Levels shrink when OI falls and are removed (counted
   as liquidated) when price trades through them. Same family of model the paid heatmap sites use — it is an estimate.

   Views:  Heatmap  — levels over time behind the candles, OI pane, estimated-liquidations pane, key levels panel.
           Liq map  — current levels by price, stacked by leverage, with cumulative long/short curves. */
'use strict';

(() => {
  const LW = window.LightweightCharts;
  const RANGES = { '12h': ['5m', 144], '24h': ['5m', 288], '3d': ['15m', 288], '1W': ['30m', 336], '2W': ['1h', 336], '1M': ['4h', 186], '3M': ['4h', 552], '6M': ['1d', 183], '1Y': ['1d', 366], 'All': ['1d', 3000] };
  const LEVS = [5, 10, 20, 25, 50, 100];
  const MODELS = {
    balanced: { label: 'Balanced', hint: 'Typical mix of leverage', w: [0.08, 0.22, 0.22, 0.18, 0.18, 0.12] },
    degen: { label: 'Degen', hint: 'Retail-heavy: lots of 50–100x', w: [0.03, 0.10, 0.15, 0.17, 0.27, 0.28] },
    conservative: { label: 'Conservative', hint: 'Mostly 5–20x', w: [0.25, 0.32, 0.20, 0.12, 0.07, 0.04] },
    custom: { label: 'Custom', hint: 'Pick tiers yourself', w: [0.08, 0.22, 0.22, 0.18, 0.18, 0.12] },
  };
  const TIER_COLORS = ['#5b9cff', '#2ed3b7', '#3ccf91', '#f5c84c', '#ff9f43', '#ff5c7a'];
  const MMR = 0.004, NB = 240;

  /* ---------- colour palettes ---------- */
  const PALETTES = {
    viridis: [[0, [24, 10, 48]], [0.18, [58, 22, 112]], [0.38, [44, 92, 170]], [0.55, [24, 160, 170]], [0.72, [60, 205, 120]], [0.88, [200, 230, 60]], [1, [255, 248, 120]]],
    thermal: [[0, [10, 6, 12]], [0.25, [70, 10, 40]], [0.5, [170, 30, 40]], [0.72, [240, 110, 30]], [0.9, [255, 210, 70]], [1, [255, 255, 220]]],
    ice: [[0, [6, 12, 30]], [0.3, [20, 50, 110]], [0.6, [30, 130, 200]], [0.85, [120, 220, 255]], [1, [240, 255, 255]]],
  };
  const LUTS = {};
  for (const [name, stops] of Object.entries(PALETTES)) {
    const lut = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) {
      const t = i / 255; let k = 0; while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
      const [t0, c0] = stops[k], [t1, c1] = stops[k + 1], f = (t - t0) / (t1 - t0);
      for (let j = 0; j < 3; j++) lut[i * 3 + j] = c0[j] + (c1[j] - c0[j]) * f;
    }
    LUTS[name] = lut;
  }
  const bgOf = () => { const l = LUTS[st.palette]; return `rgb(${l[0]},${l[1]},${l[2]})`; };

  const st = Object.assign({ symbol: 'BTCUSDT', range: '1W', model: 'balanced', tiers: LEVS.slice(), removeHit: true, gamma: 0.55, threshold: 0.04,
    palette: 'viridis', side: 'both', profile: true, bubbles: true, keyLevels: true, oiPane: true, liqPane: true, sub: 'heatmap', mapRange: 20, recent: [] }, W.store.get('liqmap', {}));
  if (!MODELS[st.model]) st.model = 'balanced';
  const save = () => W.store.set('liqmap', st);

  let built = false, chart, series, oiSeries = null, liqLSeries = null, liqSSeries = null, model = null, img = null;
  let root, info, tip, loadingTok = null, refreshTimer = null, countdownTimer = null, nextRefresh = 0;
  let perp = null, mult = 1, symIn = null, chipsEl = null, errBox = null, loadingEl = null, levelsEl = null, mapCanvas = null, mapTip = null, cdEl = null;
  let highlight = null;

  /* ======================= model ======================= */
  function weights() {
    const m = MODELS[st.model];
    return LEVS.map((lev, i) => ({ lev, i, w: st.model === 'custom' && !st.tiers.includes(lev) ? 0 : m.w[i] })).filter((t) => t.w > 0);
  }
  function buildModel(bars, oi) {
    const tiers = weights();
    const wsum = tiers.reduce((a, t) => a + t.w, 0) || 1;
    const minLev = Math.min(...tiers.map((t) => t.lev), 100);
    let lo = Infinity, hi = -Infinity;
    for (const b of bars) { lo = Math.min(lo, b.low); hi = Math.max(hi, b.high); }
    const pad = Math.min(0.6, 1.08 / minLev);
    lo *= 1 - pad; hi *= 1 + pad;
    const L0 = Math.log(lo), step = (Math.log(hi) - L0) / NB;
    const bucket = (p) => Math.floor((Math.log(p) - L0) / step);
    const priceOf = (k) => Math.exp(L0 + (k + 0.5) * step);
    const TL = LEVS.map(() => new Float64Array(NB)), TS = LEVS.map(() => new Float64Array(NB));
    const heatL = new Float32Array(bars.length * NB), heatS = new Float32Array(bars.length * NB);
    const rl = new Float64Array(bars.length), rs = new Float64Array(bars.length);
    let proxyBars = 0;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      // 1) levels traded through → liquidated
      if (st.removeHit) {
        const kl = W.clamp(bucket(b.low), 0, NB), kh = W.clamp(bucket(b.high), -1, NB - 1);
        for (const t of tiers) {
          const L = TL[t.i], S = TS[t.i];
          for (let k = kl; k < NB; k++) { rl[i] += L[k]; L[k] = 0; }
          for (let k = 0; k <= kh; k++) { rs[i] += S[k]; S[k] = 0; }
        }
      }
      // 2) open-interest change → positions opened / closed
      let opened = 0, scale = 1;
      if (oi[i] != null && oi[i - 1] != null && oi[i - 1] > 0) {
        const d = oi[i] - oi[i - 1];
        if (d > 0) opened = d; else scale = Math.max(0, oi[i] / oi[i - 1]);
      } else if (i > 0) { proxyBars++; opened = (b.quoteVolume || b.volume * b.close) * 0.035; scale = 0.985; }
      if (scale !== 1) for (const t of tiers) { const L = TL[t.i], S = TS[t.i]; for (let k = 0; k < NB; k++) { L[k] *= scale; S[k] *= scale; } }
      if (opened > 0) {
        const buy = b.volume ? W.clamp(b.takerBuy / b.volume, 0.2, 0.8) : 0.5;
        const entries = [[b.low * 0.5 + b.close * 0.5, 0.3], [(b.high + b.low + b.close) / 3, 0.4], [b.high * 0.5 + b.close * 0.5, 0.3]];
        for (const t of tiers) {
          const w = t.w / wsum;
          for (const [e, ew] of entries) {
            const kl = bucket(e * (1 - 1 / t.lev + MMR)), ks = bucket(e * (1 + 1 / t.lev - MMR));
            if (kl >= 0 && kl < NB) TL[t.i][kl] += opened * buy * w * ew;
            if (ks >= 0 && ks < NB) TS[t.i][ks] += opened * (1 - buy) * w * ew;
          }
        }
      }
      const row = i * NB;
      for (const t of tiers) { const L = TL[t.i], S = TS[t.i]; for (let k = 0; k < NB; k++) { heatL[row + k] += L[k]; heatS[row + k] += S[k]; } }
    }
    const pct = (arrA, arrB) => {
      const sample = [], n = arrA.length, stepN = Math.max(1, Math.floor(n / 25000));
      for (let i = 0; i < n; i += stepN) { const v = arrA[i] + (arrB ? arrB[i] : 0); if (v > 0) sample.push(v); }
      sample.sort((a, b) => a - b);
      return sample.length ? sample[Math.floor(sample.length * 0.993)] : 1;
    };
    const longs = new Float64Array(NB), shorts = new Float64Array(NB);
    for (const t of tiers) for (let k = 0; k < NB; k++) { longs[k] += TL[t.i][k]; shorts[k] += TS[t.i][k]; }
    return { bars, heatL, heatS, lo, hi, L0, step, priceOf, bucket, TL, TS, tiers, longs, shorts, rl, rs, oi,
      max: { both: pct(heatL, heatS), long: pct(heatL), short: pct(heatS) }, proxyShare: bars.length ? proxyBars / bars.length : 1 };
  }

  function paint() {
    if (!model) return;
    const n = model.bars.length, lut = LUTS[st.palette] || LUTS.viridis, thr = st.threshold;
    const c = img || (img = document.createElement('canvas'));
    c.width = n; c.height = NB;
    const g = c.getContext('2d'), id = g.createImageData(n, NB), d = id.data, max = model.max[st.side] || 1;
    const H = st.side === 'long' ? [model.heatL] : st.side === 'short' ? [model.heatS] : [model.heatL, model.heatS];
    for (let i = 0; i < n; i++) for (let k = 0; k < NB; k++) {
      const idx = i * NB + k;
      let v = H[0][idx] + (H[1] ? H[1][idx] : 0);
      v = Math.min(1, v / max);
      v = v <= thr ? 0 : Math.pow((v - thr) / (1 - thr), st.gamma);
      const li = Math.round(v * 255) * 3, px = ((NB - 1 - k) * n + i) * 4;
      d[px] = lut[li]; d[px + 1] = lut[li + 1]; d[px + 2] = lut[li + 2]; d[px + 3] = 255;
    }
    g.putImageData(id, 0, 0);
  }

  /* ---------- key liquidity levels: biggest clusters above / below price ---------- */
  function keyLevels() {
    if (!model) return { above: [], below: [] };
    const last = model.bars[model.bars.length - 1].close;
    const L = st.side === 'short' ? null : model.longs, S = st.side === 'long' ? null : model.shorts;
    const val = (k) => (L ? L[k] : 0) + (S ? S[k] : 0);
    const sm = new Float64Array(NB);
    for (let k = 0; k < NB; k++) sm[k] = val(k) + 0.6 * ((k > 0 ? val(k - 1) : 0) + (k < NB - 1 ? val(k + 1) : 0));
    const peaks = [];
    for (let k = 1; k < NB - 1; k++) if (sm[k] > 0 && sm[k] >= sm[k - 1] && sm[k] >= sm[k + 1]) peaks.push(k);
    let peakMax = 0; for (const k of peaks) peakMax = Math.max(peakMax, sm[k]);
    const pick = (cands) => {
      cands.sort((a, b) => sm[b] - sm[a]);
      const out = [];
      for (const k of cands) { if (sm[k] < peakMax * 0.03) break; if (out.some((o) => Math.abs(o.k - k) < 4)) continue; out.push({ k, price: model.priceOf(k), usd: val(k - 1) + val(k) + val(k + 1), long: (L ? L[k - 1] + L[k] + L[k + 1] : 0), short: (S ? S[k - 1] + S[k] + S[k + 1] : 0) }); if (out.length >= 5) break; }
      return out.map((o) => ({ ...o, dist: (o.price / last - 1) * 100 })).sort((a, b) => Math.abs(a.dist) - Math.abs(b.dist));
    };
    return { above: pick(peaks.filter((k) => model.priceOf(k) > last)), below: pick(peaks.filter((k) => model.priceOf(k) < last)), last };
  }

  /* ======================= heatmap primitive ======================= */
  const primitive = {
    attached({ requestUpdate }) { this.req = requestUpdate; },
    detached() {},
    updateAllViews() {},
    paneViews() {
      return [{ zOrder: () => 'bottom', renderer: () => ({ draw: (target) => {
        if (!model || !img) return;
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const ts = chart.timeScale(), n = model.bars.length;
          const x0 = ts.logicalToCoordinate(0), x1 = ts.logicalToCoordinate(n - 1);
          const yTop = series.priceToCoordinate(model.hi), yBot = series.priceToCoordinate(model.lo);
          if (x0 == null || x1 == null || yTop == null || yBot == null) return;
          const bw = n > 1 ? (x1 - x0) / (n - 1) : 8;
          ctx.fillStyle = bgOf(); ctx.fillRect(0, 0, mediaSize.width, mediaSize.height);
          ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, n, NB, x0 - bw / 2, yTop, bw * n, yBot - yTop);
          if (st.profile) drawProfile(ctx, mediaSize);
          if (st.keyLevels) drawKeyLevels(ctx, mediaSize);
          if (st.bubbles) drawBubbles(ctx);
        });
      } }) }];
    },
  };
  function yRange(k) {
    const y1 = series.priceToCoordinate(Math.exp(model.L0 + k * model.step)), y2 = series.priceToCoordinate(Math.exp(model.L0 + (k + 1) * model.step));
    return y1 == null || y2 == null ? null : [Math.min(y1, y2), Math.max(1, Math.abs(y1 - y2) - 0.5)];
  }
  function drawProfile(ctx, size) {
    const L = st.side === 'short' ? null : model.longs, S = st.side === 'long' ? null : model.shorts;
    let maxV = 0; for (let k = 0; k < NB; k++) maxV = Math.max(maxV, L ? L[k] : 0, S ? S[k] : 0);
    if (!maxV) return;
    const W0 = size.width * 0.15, right = size.width;
    for (let k = 0; k < NB; k++) {
      const yr = yRange(k); if (!yr) continue;
      const wl = L ? L[k] / maxV * W0 : 0, ws = S ? S[k] / maxV * W0 : 0;
      if (wl > 0.3) { ctx.fillStyle = 'rgba(255,92,122,.85)'; ctx.fillRect(right - wl, yr[0], wl, yr[1]); }
      if (ws > 0.3) { ctx.fillStyle = 'rgba(60,207,145,.85)'; ctx.fillRect(right - ws, yr[0], ws, yr[1]); }
    }
  }
  function drawKeyLevels(ctx, size) {
    const { above, below } = keyLevels();
    ctx.font = '11px ' + W.FONT; ctx.textBaseline = 'middle';
    const used = [];
    for (const lv of [...above.slice(0, 3), ...below.slice(0, 3)].sort((a, b) => b.usd - a.usd)) {
      const y = series.priceToCoordinate(lv.price); if (y == null || y < 10 || y > size.height - 10) continue;
      if (used.some((u) => Math.abs(u - y) < 20)) continue;
      used.push(y);
      const hot = highlight && Math.abs(highlight - lv.price) / lv.price < 1e-9;
      const col = lv.price > (model.bars.at(-1).close) ? '#3ccf91' : '#ff5c7a';
      ctx.strokeStyle = col; ctx.globalAlpha = hot ? 1 : 0.75; ctx.lineWidth = hot ? 2 : 1; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(size.width * 0.55, y); ctx.lineTo(size.width, y); ctx.stroke(); ctx.setLineDash([]);
      const txt = `$${W.fmtCompact(lv.usd)} · ${W.fmtPct(lv.dist)}`, tw = ctx.measureText(txt).width;
      const x = size.width * 0.55 - tw - 14;
      ctx.globalAlpha = 0.9; ctx.fillStyle = 'rgba(10,6,22,.85)'; ctx.beginPath(); ctx.roundRect(x, y - 9, tw + 12, 18, 9); ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.stroke(); ctx.globalAlpha = 1;
      ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.fillText(txt, x + 6, y + 0.5);
    }
    if (highlight && ![...above, ...below].some((l) => l.price === highlight)) highlight = null;
  }
  function drawBubbles(ctx) {
    const ts = chart.timeScale(), bars = model.bars, iv = model.iv;
    for (const l of W.futures.liqs) {
      if (l.s !== perp) continue;
      const t = W.bucketStart(Math.floor(l.t / 1000), iv); let i = W.bsearch(bars, t); if (i < 0) i = bars.length - 1;
      const x = ts.logicalToCoordinate(i), y = series.priceToCoordinate(l.p); if (x == null || y == null) continue;
      const r = W.clamp(Math.sqrt(l.usd) / 16, 3, 28);
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = l.side === 'long' ? 'rgba(255,92,122,.5)' : 'rgba(60,207,145,.5)'; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke();
    }
  }

  /* ======================= liquidation map (current levels by price) ======================= */
  function drawMap() {
    if (!mapCanvas || st.sub !== 'map') return;
    const host = mapCanvas.parentElement, w = host.clientWidth, h = host.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!w || !h) return;
    mapCanvas.width = Math.round(w * dpr); mapCanvas.height = Math.round(h * dpr); mapCanvas.style.width = w + 'px'; mapCanvas.style.height = h + 'px';
    const ctx = mapCanvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = W.cssVar('--chart-bg'); ctx.fillRect(0, 0, w, h);
    if (!model) return;
    const last = model.bars.at(-1).close, R = st.mapRange / 100;
    const pmin = last * (1 - R), pmax = last * (1 + R);
    const k0 = W.clamp(model.bucket(pmin), 0, NB - 1), k1 = W.clamp(model.bucket(pmax), 0, NB - 1);
    const pad = { l: 64, r: 70, t: 60, b: 34 }, pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const xOf = (p) => pad.l + (p - pmin) / (pmax - pmin) * pw;
    const lastK = model.bucket(last);
    // per-bucket stacks (longs below price, shorts above)
    const stack = [];
    let maxBar = 0;
    for (let k = k0; k <= k1; k++) {
      const below = k <= lastK;
      const parts = model.tiers.map((t) => (below ? (st.side === 'short' ? 0 : model.TL[t.i][k]) : (st.side === 'long' ? 0 : model.TS[t.i][k])));
      const sum = parts.reduce((a, b) => a + b, 0); maxBar = Math.max(maxBar, sum);
      stack.push({ k, parts, sum, below });
    }
    // cumulative curves from current price outward
    const cumL = new Map(), cumS = new Map(); let acc = 0;
    for (let k = lastK; k >= k0; k--) { acc += st.side === 'short' ? 0 : model.longs[k]; cumL.set(k, acc); }
    const totL = acc; acc = 0;
    for (let k = lastK + 1; k <= k1; k++) { acc += st.side === 'long' ? 0 : model.shorts[k]; cumS.set(k, acc); }
    const totS = acc, maxCum = Math.max(totL, totS, 1);
    maxBar = maxBar || 1;
    // grid + axes
    ctx.strokeStyle = W.cssVar('--grid'); ctx.lineWidth = 1; ctx.font = '11px ' + W.FONT; ctx.fillStyle = W.cssVar('--text-faint');
    for (let g = 0; g <= 4; g++) {
      const y = pad.t + ph - ph * g / 4;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y); ctx.stroke();
      ctx.textAlign = 'right'; ctx.fillText('$' + W.fmtCompact(maxBar * g / 4), pad.l - 6, y + 4);
      ctx.textAlign = 'left'; ctx.fillText('$' + W.fmtCompact(maxCum * g / 4), pad.l + pw + 6, y + 4);
    }
    const dec = W.autoDecimals(last);
    for (let g = 0; g <= 6; g++) { const p = pmin + (pmax - pmin) * g / 6; ctx.textAlign = 'center'; ctx.fillText(W.fmtPrice(p, dec), xOf(p), h - 12); }
    // bars
    for (const s of stack) {
      const xa = xOf(Math.max(pmin, Math.exp(model.L0 + s.k * model.step))), xb = xOf(Math.min(pmax, Math.exp(model.L0 + (s.k + 1) * model.step)));
      const bw = Math.max(1, xb - xa - 1); let y = pad.t + ph;
      s.parts.forEach((v, j) => { if (!v) return; const hh = v / maxBar * ph; ctx.fillStyle = TIER_COLORS[model.tiers[j].i]; ctx.globalAlpha = 0.9; ctx.fillRect(xa, y - hh, bw, hh); y -= hh; });
      ctx.globalAlpha = 1;
      s.x0 = xa; s.x1 = xa + bw;
    }
    // cumulative curves
    const curve = (map, col, fill) => {
      const ks = [...map.keys()].sort((a, b) => a - b); if (!ks.length) return;
      ctx.beginPath();
      ks.forEach((k, i) => { const x = xOf(model.priceOf(k)), y = pad.t + ph - map.get(k) / maxCum * ph; if (!i) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      ctx.strokeStyle = col; ctx.lineWidth = 2.2; ctx.stroke();
      ctx.lineTo(xOf(model.priceOf(ks.at(-1))), pad.t + ph); ctx.lineTo(xOf(model.priceOf(ks[0])), pad.t + ph); ctx.closePath();
      ctx.fillStyle = fill; ctx.fill();
    };
    curve(cumL, '#ff5c7a', 'rgba(255,92,122,.08)');
    curve(cumS, '#3ccf91', 'rgba(60,207,145,.08)');
    // current price
    const xp = xOf(last);
    ctx.strokeStyle = W.cssVar('--text'); ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(xp, pad.t - 6); ctx.lineTo(xp, pad.t + ph); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = W.cssVar('--text'); ctx.textAlign = 'center'; ctx.font = '600 12px ' + W.FONT; ctx.fillText('Current ' + W.fmtPrice(last, dec), xp, pad.t - 10);
    // headline totals
    ctx.font = '12px ' + W.FONT; ctx.textAlign = 'left'; ctx.fillStyle = '#ff5c7a';
    ctx.fillText(`Cumulative long liquidations ↓  $${W.fmtCompact(totL)}`, pad.l, 18);
    ctx.textAlign = 'right'; ctx.fillStyle = '#3ccf91';
    ctx.fillText(`$${W.fmtCompact(totS)}  ↑ Cumulative short liquidations`, pad.l + pw, 18);
    mapCanvas._geo = { stack, xOf, pad, pw, ph, cumL, cumS, last, dec };
  }
  function mapHover(e) {
    const g = mapCanvas?._geo; if (!g || !model) return;
    const r = mapCanvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const s = g.stack.find((q) => x >= q.x0 - 0.5 && x <= q.x1 + 0.5);
    if (!s || y < g.pad.t || y > g.pad.t + g.ph) { mapTip.classList.remove('show'); return; }
    const p = model.priceOf(s.k);
    const rows = model.tiers.map((t, j) => s.parts[j] ? `<span><i style="background:${TIER_COLORS[t.i]}"></i>${t.lev}x</span><b>$${W.fmtCompact(s.parts[j])}</b>` : '').join('');
    const cum = s.below ? g.cumL.get(s.k) : g.cumS.get(s.k);
    mapTip.innerHTML = `<div class="mt-h">${W.fmtPrice(p, g.dec)} <small>${W.fmtPct((p / g.last - 1) * 100)}</small></div><div class="mt-g">${rows || '<span class="dim">no levels</span><b></b>'}</div>
      <div class="mt-f">${s.below ? 'Longs' : 'Shorts'} liquidated if price reaches here: <b>$${W.fmtCompact(cum || 0)}</b></div>`;
    mapTip.style.left = Math.min(x + 14, r.width - 230) + 'px'; mapTip.style.top = Math.max(8, y - 60) + 'px';
    mapTip.classList.add('show');
  }

  /* ======================= side panel: key levels & imbalance ======================= */
  function renderLevels() {
    if (!levelsEl) return;
    if (!model) { levelsEl.innerHTML = ''; return; }
    const { above, below, last } = keyLevels();
    const dec = W.autoDecimals(last);
    const near = (pct) => { let l = 0, s = 0; for (let k = 0; k < NB; k++) { const d = model.priceOf(k) / last - 1; if (d < 0 && d >= -pct) l += model.longs[k]; if (d > 0 && d <= pct) s += model.shorts[k]; } return [l, s]; };
    const spot = W.data.symbol(st.symbol) ? st.symbol : null;
    const bar = (pct) => { const [l, s] = near(pct), tot = l + s || 1; return `<div class="imb"><div class="imb-h"><span>±${pct * 100}%</span><span><i class="down">$${W.fmtCompact(l)}</i> · <i class="up">$${W.fmtCompact(s)}</i></span></div><div class="imb-b"><i class="l" style="width:${(l / tot * 100).toFixed(1)}%"></i><i class="s" style="width:${(s / tot * 100).toFixed(1)}%"></i></div></div>`; };
    const row = (lv, side) => `<div class="kl ${side}" data-p="${lv.price}"><div><b>${W.fmtPrice(lv.price, dec)}</b><small>${W.fmtPct(lv.dist)}</small></div><div><span>$${W.fmtCompact(lv.usd)}</span>${spot ? `<button class="kl-bell" title="Alert when price reaches this level" data-p="${lv.price / mult}">${W.icon('bell')}</button>` : ''}</div></div>`;
    const realL = model.rl.reduce((a, b) => a + b, 0), realS = model.rs.reduce((a, b) => a + b, 0);
    const live = W.futures.bySym.get(perp);
    levelsEl.innerHTML = `
      <h4>Liquidity imbalance</h4>
      <p class="kl-sub">Longs at risk below <i class="down">●</i> vs shorts above <i class="up">●</i></p>
      ${bar(0.02)}${bar(0.05)}${bar(0.1)}
      <h4>Key levels above <small>short liquidations</small></h4>
      ${above.map((l) => row(l, 'up')).join('') || '<p class="kl-sub">none in range</p>'}
      <h4>Key levels below <small>long liquidations</small></h4>
      ${below.map((l) => row(l, 'down')).join('') || '<p class="kl-sub">none in range</p>'}
      <h4>Liquidated in this range <small>model estimate</small></h4>
      <div class="kl-tot"><span class="down">Longs $${W.fmtCompact(realL)}</span><span class="up">Shorts $${W.fmtCompact(realS)}</span></div>
      <h4>Real liquidations <small>since you opened Wick</small></h4>
      <div class="kl-tot"><span class="down">Longs $${W.fmtCompact(live?.long || 0)}</span><span class="up">Shorts $${W.fmtCompact(live?.short || 0)}</span></div>`;
  }

  /* ======================= data ======================= */
  async function load() {
    const tok = loadingTok = {};
    const [ivCode, count] = RANGES[st.range];
    const iv = W.parseInterval(ivCode);
    setLoading(`Loading ${st.symbol} · ${st.range}…`);
    errBox.classList.remove('show');
    try {
      const pm = await W.futures.perpFor(st.symbol);
      if (tok !== loadingTok) return;
      if (!pm) {
        const set = await W.futures.perpSet();
        throw new Error(set.size ? `${st.symbol} has no perpetual futures contract on Binance/Bybit, so there is no open interest or liquidations to map.` : 'Futures market list unavailable — Binance and Bybit futures look blocked on your network (a VPN fixes this).');
      }
      perp = pm.perp; mult = pm.mult;
      let bars = [], end = null;
      while (bars.length < count) {
        const need = Math.min(1000, count - bars.length);
        const chunk = await W.futures.klines(perp, ivCode, need, end);
        if (!chunk.length) break;
        bars = chunk.concat(bars.filter((b) => b.time > chunk[chunk.length - 1].time));
        if (chunk.length < need) break;
        end = chunk[0].time;
      }
      if (tok !== loadingTok) return;
      if (!bars.length) throw new Error('no candles');
      const now = Math.floor(Date.now() / 1000);
      let oiMap = new Map();
      try { oiMap = await W.futures.openInterest(perp, iv.sec, bars[0].time - iv.sec, now); } catch { /* proxy */ }
      if (tok !== loadingTok) return;
      const pts = [...oiMap.entries()].sort((a, b) => a[0] - b[0]);
      const oi = new Array(bars.length).fill(null);
      let j = -1;
      for (let i = 0; i < bars.length; i++) {
        const edge = bars[i].time + iv.sec - 1;
        while (j + 1 < pts.length && pts[j + 1][0] <= edge) j++;
        if (j >= 0 && pts[j][0] > bars[i].time - 2 * iv.sec) { const v = pts[j][1]; oi[i] = typeof v === 'object' ? v.coin * bars[i].close : v; }
      }
      const keepView = model && model.symbol === perp && model.range === st.range ? chart.timeScale().getVisibleLogicalRange() : null;
      model = buildModel(bars, oi);
      model.iv = iv; model.symbol = perp; model.range = st.range;
      paint();
      const dec = W.autoDecimals(bars[bars.length - 1].close);
      series.applyOptions({ priceFormat: { type: 'price', precision: dec, minMove: 1 / 10 ** dec } });
      series.setData(bars);
      setPaneData();
      if (keepView) chart.timeScale().setVisibleLogicalRange(keepView); else chart.timeScale().fitContent();
      primitive.req?.();
      renderStats(dec); renderLevels(); drawMap();
      setLoading(null);
      renderChips();
      scheduleRefresh();
    } catch (e) {
      if (tok !== loadingTok) return;
      setLoading(null);
      model = null; img = null; series.setData([]); setPaneData(); primitive.req?.(); renderLevels(); drawMap();
      errBox.textContent = `Couldn't build the heatmap for ${st.symbol}: ${e.message || e}`;
      errBox.classList.add('show');
      setInfo(`${st.symbol}: ${e.message || e}`, true);
      renderChips();
    }
  }
  /** rebuild only the model (settings changed) — no network */
  function rebuild() {
    if (!model) return;
    const { bars, oi, iv, symbol, range } = model;
    model = buildModel(bars, oi); Object.assign(model, { iv, symbol, range });
    paint(); setPaneData(); primitive.req?.();
    renderStats(W.autoDecimals(bars.at(-1).close)); renderLevels(); drawMap();
  }
  function setupPanes() {
    for (const s of [oiSeries, liqLSeries, liqSSeries]) if (s) { try { chart.removeSeries(s); } catch { /* */ } }
    oiSeries = liqLSeries = liqSSeries = null;
    const fmt = { type: 'custom', minMove: 1, formatter: (v) => '$' + W.fmtCompact(Math.abs(v)) };
    let pane = 1;
    if (st.oiPane) { oiSeries = chart.addSeries(LW.LineSeries, { color: '#f5c84c', lineWidth: 2, priceLineVisible: false, priceFormat: fmt, title: 'OI' }, pane++); }
    if (st.liqPane) {
      liqSSeries = chart.addSeries(LW.HistogramSeries, { color: '#3ccf91', priceLineVisible: false, lastValueVisible: false, priceFormat: fmt, title: '' }, pane);
      liqLSeries = chart.addSeries(LW.HistogramSeries, { color: '#ff5c7a', priceLineVisible: false, lastValueVisible: false, priceFormat: fmt, title: '' }, pane);
    }
    chart.panes().forEach((p, i) => p.setStretchFactor(i === 0 ? 5 : 1));
    setPaneData();
  }
  function setPaneData() {
    const bars = model ? model.bars : [];
    if (oiSeries) oiSeries.setData(model ? bars.map((b, i) => model.oi[i] == null ? { time: b.time } : { time: b.time, value: model.oi[i] }) : []);
    if (liqSSeries) liqSSeries.setData(model ? bars.map((b, i) => ({ time: b.time, value: model.rs[i] })) : []);
    if (liqLSeries) liqLSeries.setData(model ? bars.map((b, i) => ({ time: b.time, value: -model.rl[i] })) : []);
    paneLabels();
  }
  function paneLabels() {
    W.$$('.lm-pane-label', root).forEach((n) => n.remove());
    if (!chart) return;
    const panes = chart.panes(), host = W.$('.lm-chart', root); let top = 0, idx = 0;
    const names = [];
    if (st.oiPane) names.push(model && model.oi.some((v) => v != null) ? 'Open interest' : 'Open interest — unavailable (blocked or no history for this range)');
    if (st.liqPane) names.push('Estimated liquidations  ▲ shorts  ▼ longs');
    panes.forEach((p, i) => {
      if (i > 0 && names[idx] != null) host.parentElement.append(W.el('div', { class: 'lm-pane-label', style: { top: (top + 4) + 'px' } }, names[idx++]));
      top += p.getHeight() + 1;
    });
  }

  function renderStats(dec) {
    const m = model, last = m.bars.at(-1).close;
    let bl = -1, bs = -1;
    for (let k = 0; k < NB; k++) { if (bl < 0 || m.longs[k] > m.longs[bl]) bl = k; if (bs < 0 || m.shorts[k] > m.shorts[bs]) bs = k; }
    const sumL = m.longs.reduce((a, b) => a + b, 0), sumS = m.shorts.reduce((a, b) => a + b, 0);
    const oiNow = m.oi.findLast?.((v) => v != null) ?? [...m.oi].reverse().find((v) => v != null);
    const src = m.proxyShare > 0.5 ? '<span class="warn">volume-based estimate (open-interest history unavailable for this range)</span>' : m.proxyShare > 0.05 ? `OI-based, ${(m.proxyShare * 100).toFixed(0)}% of bars volume-estimated` : 'open-interest based';
    info.classList.remove('err');
    info.innerHTML = `
      <div class="lm-stat"><span>Price</span><b>${W.fmtPrice(last, dec)}</b><small>${perp}</small></div>
      <div class="lm-stat"><span>Open interest</span><b>${oiNow != null ? '$' + W.fmtCompact(oiNow) : '—'}</b><small>${W.futures.status.binance === 'ok' ? 'Binance' : W.futures.status.bybit === 'ok' ? 'Bybit' : 'source n/a'}</small></div>
      <div class="lm-stat"><span>Biggest long cluster</span><b class="down">${W.fmtPrice(m.priceOf(bl), dec)}</b><small>$${W.fmtCompact(m.longs[bl])} · ${W.fmtPct((m.priceOf(bl) / last - 1) * 100)}</small></div>
      <div class="lm-stat"><span>Biggest short cluster</span><b class="up">${W.fmtPrice(m.priceOf(bs), dec)}</b><small>$${W.fmtCompact(m.shorts[bs])} · ${W.fmtPct((m.priceOf(bs) / last - 1) * 100)}</small></div>
      <div class="lm-stat"><span>Total at risk</span><b><i class="down">$${W.fmtCompact(sumL)}</i> / <i class="up">$${W.fmtCompact(sumS)}</i></b><small>${sumS > sumL ? 'more shorts above → upside magnet' : 'more longs below → downside magnet'}</small></div>
      <div class="lm-src">Contract <b>${perp}</b>${mult !== 1 ? ` (1 unit = ${mult} ${st.symbol.replace(/USDT$/, '')}; prices per contract)` : ''} · Model: ${MODELS[st.model].label}, ${src}. Estimates, not exchange data. Bubbles = real liquidations since you opened Wick.</div>`;
  }
  function setInfo(msg, err) { if (info) { info.textContent = msg; info.classList.toggle('err', !!err); } }
  function setLoading(msg) { if (!loadingEl) return; loadingEl.textContent = msg || ''; loadingEl.classList.toggle('show', !!msg); }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    const secs = { '12h': 60, '24h': 60, '3d': 120, '1W': 120, '2W': 180 }[st.range] || 300;
    nextRefresh = Date.now() + secs * 1000;
    refreshTimer = setTimeout(() => { if (W.app.view === 'liq' && !document.hidden) load(); else scheduleRefresh(); }, secs * 1000);
  }

  /** accept "fet", "FET/USDT", "fetusdt", "1000pepe" … */
  function normalize(v) {
    let s = String(v || '').trim().toUpperCase().replace(/[\s/:_-]/g, '').replace(/PERP$/, '');
    if (!s) return null;
    if (!/(USDT|USDC)$/.test(s)) s += 'USDT';
    return s;
  }
  function pick(sym) {
    const s = normalize(sym); if (!s) return;
    st.symbol = s; symIn.value = s;
    st.recent = [s, ...(st.recent || []).filter((x) => x !== s)].slice(0, 6);
    save(); load();
  }
  function renderChips() {
    if (!chipsEl) return;
    const chartSym = W.app.active && !W.app.active.synthetic ? W.app.active.symbol : null;
    const list = [...new Set([chartSym, ...(st.recent || []), 'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT'].filter(Boolean))].slice(0, 8);
    chipsEl.innerHTML = '';
    for (const s of list) chipsEl.append(W.el('button', { class: s === st.symbol ? 'on' : '', title: s === chartSym ? 'Pair on your active chart' : s, onclick: () => pick(s) }, (s === chartSym ? '◉ ' : '') + s.replace(/USDT$/, '')));
  }

  /* ======================= UI ======================= */
  function seg(cls, items, cur, onPick, title) {
    const box = W.el('div', { class: 'seg ' + cls, title: title || '' });
    for (const [v, l, hint] of items) box.append(W.el('button', { class: v === cur ? 'on' : '', 'data-v': v, title: hint || '', onclick: (e) => { W.$$('button', box).forEach((b) => b.classList.toggle('on', b === e.currentTarget)); onPick(v); } }, l));
    return box;
  }
  function showSub(sub) {
    st.sub = sub; save();
    root.classList.toggle('sub-map', sub === 'map');
    W.$$('.lm-subtabs button', root).forEach((b) => b.classList.toggle('on', b.dataset.v === sub));
    if (sub === 'map') requestAnimationFrame(drawMap); else requestAnimationFrame(() => { primitive.req?.(); paneLabels(); });
  }
  function build() {
    built = true;
    root = W.$('#view-liq');
    // --- row 1: what to show ---
    symIn = W.el('input', { class: 'lm-sym', value: st.symbol, list: 'lm-perps', spellcheck: 'false', placeholder: 'Type a coin…', title: 'Any coin with perpetual futures — type FET, PEPE, SOL…' });
    const dl = W.el('datalist', { id: 'lm-perps' });
    const options = new Set();
    W.futures.perpSet().then((set) => { const T = W.data.tickers; [...set].sort((a, b) => (T.get(b)?.q || 0) - (T.get(a)?.q || 0)).slice(0, 600).forEach((s) => { options.add(s); dl.append(W.el('option', { value: s })); }); });
    const commit = () => { const v = normalize(symIn.value); if (v && v !== st.symbol) pick(v); else if (v) symIn.value = v; };
    symIn.addEventListener('change', commit);
    symIn.addEventListener('input', () => { if (options.has(symIn.value.trim().toUpperCase())) commit(); });
    symIn.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { commit(); symIn.blur(); } });
    symIn.addEventListener('focus', () => symIn.select());
    chipsEl = W.el('div', { class: 'lm-chips' });
    cdEl = W.el('span', { class: 'lm-cd', title: 'Auto-refresh' });
    const subtabs = seg('lm-subtabs', [['heatmap', 'Heatmap'], ['map', 'Liquidation map']], st.sub, showSub);
    const row1 = W.el('div', { class: 'lm-bar' },
      W.el('div', { class: 'lm-title' }, W.el('i', { html: W.icon('flame') }), W.el('b', {}, 'Liquidations')), subtabs, symIn, dl, chipsEl,
      W.el('div', { class: 'grow' }), cdEl,
      W.el('button', { class: 'tb', title: 'Refresh now', html: W.icon('sync'), onclick: () => load() }),
      W.el('button', { class: 'tb', title: 'Screenshot', html: W.icon('camera'), onclick: () => shot() }),
      W.el('button', { class: 'tb', title: 'Open this pair on the chart', html: W.icon('chart'), onclick: () => { W.app.setView('chart'); W.app.loadSymbol(W.data.symbol(st.symbol) ? st.symbol : 'BTCUSDT'); } }));
    // --- row 2: how to model / draw it ---
    const ranges = seg('lm-ranges', Object.keys(RANGES).map((r) => [r, r]), st.range, (v) => { st.range = v; save(); load(); });
    const tiersBox = W.el('div', { class: 'seg lm-tiers', title: 'Leverage tiers (Custom model)' });
    const renderTiers = () => {
      tiersBox.innerHTML = '';
      tiersBox.style.display = st.model === 'custom' ? '' : 'none';
      for (const lev of LEVS) tiersBox.append(W.el('button', { class: st.tiers.includes(lev) ? 'on' : '', onclick: () => { st.tiers = st.tiers.includes(lev) ? st.tiers.filter((x) => x !== lev) : [...st.tiers, lev].sort((a, b) => a - b); if (!st.tiers.length) st.tiers = [lev]; save(); renderTiers(); rebuild(); } }, lev + 'x'));
    };
    const models = seg('lm-models', Object.entries(MODELS).map(([k, m]) => [k, m.label, m.hint]), st.model, (v) => { st.model = v; save(); renderTiers(); rebuild(); }, 'Leverage model');
    const sides = seg('lm-sides', [['both', 'Both'], ['long', 'Longs'], ['short', 'Shorts']], st.side, (v) => { st.side = v; save(); paint(); primitive.req?.(); renderLevels(); drawMap(); }, 'Which side to show');
    const pal = seg('lm-pal', [['viridis', '●', 'Viridis'], ['thermal', '●', 'Thermal'], ['ice', '●', 'Ice']], st.palette, (v) => { st.palette = v; save(); paint(); chart.applyOptions({ layout: { background: { type: 'solid', color: bgOf() } } }); primitive.req?.(); }, 'Palette');
    const slider = (label, key, min, max, stepv, after) => W.el('span', { class: 'lm-g', title: label }, label, W.el('input', { type: 'range', min, max, step: stepv, value: st[key], oninput: (e) => { st[key] = +e.target.value; save(); after(); } }));
    const tg = (key, label, after) => W.el('label', { class: 'chk' }, W.el('input', { type: 'checkbox', checked: st[key], onchange: (e) => { st[key] = e.target.checked; save(); after(); } }), W.el('span', {}, label));
    const mapRange = seg('lm-mr', [[10, '±10%'], [20, '±20%'], [30, '±30%'], [50, '±50%']], st.mapRange, (v) => { st.mapRange = +v; save(); drawMap(); }, 'Price range');
    const row2 = W.el('div', { class: 'lm-bar lm-bar2' }, ranges, models, tiersBox, sides,
      W.el('span', { class: 'lm-only-heat' }, slider('Intensity', 'gamma', 0.2, 1.2, 0.05, () => { paint(); primitive.req?.(); }), slider('Threshold', 'threshold', 0, 0.5, 0.01, () => { paint(); primitive.req?.(); }), pal),
      W.el('span', { class: 'lm-only-map' }, mapRange),
      W.el('details', { class: 'lm-more' }, W.el('summary', {}, 'Layers'),
        W.el('div', { class: 'lm-more-box' },
          tg('keyLevels', 'Key level lines', () => { primitive.req?.(); }), tg('profile', 'Level profile (right edge)', () => primitive.req?.()), tg('bubbles', 'Real liquidations (bubbles)', () => primitive.req?.()),
          tg('oiPane', 'Open interest pane', () => setupPanes()), tg('liqPane', 'Estimated liquidations pane', () => setupPanes()),
          tg('removeHit', 'Remove levels once price hits them', () => rebuild()))));
    renderTiers();
    // --- main area ---
    const host = W.el('div', { class: 'lm-chart' });
    tip = W.el('div', { class: 'lm-tip' });
    errBox = W.el('div', { class: 'lm-err' });
    loadingEl = W.el('div', { class: 'lm-loading' });
    const legend = W.el('div', { class: 'lm-legend' }, W.el('span', {}, 'low'), W.el('i'), W.el('span', {}, 'high'));
    mapCanvas = W.el('canvas', { class: 'lm-map' });
    mapTip = W.el('div', { class: 'lm-tip map' });
    const mapLegend = W.el('div', { class: 'lm-map-legend' }, ...LEVS.map((l, i) => W.el('span', {}, W.el('i', { style: { background: TIER_COLORS[i] } }), l + 'x')));
    const mapWrap = W.el('div', { class: 'lm-mapwrap' }, mapCanvas, mapTip, mapLegend);
    mapCanvas.addEventListener('mousemove', mapHover);
    mapCanvas.addEventListener('mouseleave', () => mapTip.classList.remove('show'));
    levelsEl = W.el('div', { class: 'lm-levels' });
    levelsEl.addEventListener('click', (e) => {
      const bell = e.target.closest('.kl-bell');
      if (bell) { e.stopPropagation(); W.app.alertDialog(st.symbol, +bell.dataset.p); return; }
      const r = e.target.closest('.kl'); if (r) { highlight = +r.dataset.p; primitive.req?.(); }
    });
    const stage = W.el('div', { class: 'lm-stage' }, W.el('div', { class: 'lm-heatwrap' }, host, tip, legend), mapWrap, errBox, loadingEl);
    info = W.el('div', { class: 'lm-info' });
    root.append(row1, row2, W.el('div', { class: 'lm-main' }, stage, levelsEl), info);

    chart = LW.createChart(host, {
      autoSize: true,
      layout: { background: { type: 'solid', color: bgOf() }, textColor: '#b9b3d6', fontFamily: W.FONT, fontSize: 11, attributionLogo: false,
        panes: { separatorColor: 'rgba(255,255,255,.08)', enableResize: true } },
      grid: { vertLines: { color: 'rgba(255,255,255,.04)' }, horzLines: { color: 'rgba(255,255,255,.04)' } },
      rightPriceScale: { mode: 1, borderColor: 'rgba(255,255,255,.08)', scaleMargins: { top: 0.04, bottom: 0.04 } },
      timeScale: { borderColor: 'rgba(255,255,255,.08)', timeVisible: true, rightOffset: 4 },
      crosshair: { mode: 0, vertLine: { color: 'rgba(255,255,255,.35)', labelBackgroundColor: '#3a2a6a' }, horzLine: { color: 'rgba(255,255,255,.35)', labelBackgroundColor: '#3a2a6a' } },
      localization: { timeFormatter: (t) => W.fmtDateTime(t) },
      kineticScroll: { mouse: true, touch: true },
    });
    series = chart.addSeries(LW.CandlestickSeries, { upColor: '#e9e4ff', downColor: '#7a6aa8', borderVisible: false, wickUpColor: '#e9e4ff', wickDownColor: '#7a6aa8', priceLineColor: '#fff' });
    series.attachPrimitive(primitive);
    setupPanes();
    chart.subscribeCrosshairMove(W.rafThrottle((p) => {
      if (!model || !p || !p.point || p.logical == null || p.paneIndex > 0) { tip.classList.remove('show'); return; }
      const i = Math.round(p.logical), price = series.coordinateToPrice(p.point.y);
      if (i < 0 || i >= model.bars.length || price == null) { tip.classList.remove('show'); return; }
      const k = model.bucket(price); if (k < 0 || k >= NB) { tip.classList.remove('show'); return; }
      const L = model.heatL[i * NB + k], S = model.heatS[i * NB + k], last = model.bars.at(-1).close;
      tip.innerHTML = `<b>${W.fmtPrice(price, W.autoDecimals(price))}</b> <small>${W.fmtPct((price / last - 1) * 100)}</small><span>${W.fmtDateTime(model.bars[i].time)}</span>
        <span class="tt-row"><i class="down">Longs</i><b>$${W.fmtCompact(L)}</b></span><span class="tt-row"><i class="up">Shorts</i><b>$${W.fmtCompact(S)}</b></span>`;
      tip.style.left = Math.min(p.point.x + 16, host.clientWidth - 200) + 'px'; tip.style.top = Math.max(4, p.point.y - 40) + 'px';
      tip.classList.add('show');
    }));
    new ResizeObserver(W.debounce(() => { if (st.sub === 'map') drawMap(); else paneLabels(); }, 80)).observe(stage);
    W.bus.on('liquidation', W.rafThrottle((l) => { if (W.app.view === 'liq' && l.s === perp) { if (st.bubbles) primitive.req?.(); renderLevelsSoon(); } }));
    countdownTimer = setInterval(() => { if (cdEl && nextRefresh) { const s = Math.max(0, Math.round((nextRefresh - Date.now()) / 1000)); cdEl.textContent = `↻ ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; } }, 1000);
    showSub(st.sub);
  }
  const renderLevelsSoon = W.debounce(() => renderLevels(), 1500);

  function shot() {
    const name = `wick-liq-${perp || st.symbol}-${st.range}-${st.sub}.png`;
    const src = st.sub === 'map' ? mapCanvas : chart.takeScreenshot();
    src.toBlob((blob) => {
      const a = W.el('a', { href: URL.createObjectURL(blob), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      W.toast('Screenshot saved', 'ok');
    });
  }

  W.liqmap = {
    /** symbol = the active chart's pair. Follows the chart whenever the chart pair changed, but keeps a coin you
        typed in the heatmap until you change the chart. */
    show(symbol, force) {
      if (!built) build();
      if (symbol && (force || symbol !== st.lastChart)) {
        st.lastChart = symbol;
        if (symbol !== st.symbol) { st.symbol = symbol; symIn.value = symbol; }
        save();
      }
      renderChips();
      load();
    },
    hide() { clearTimeout(refreshTimer); },
    _model: () => model,
    _keyLevels: () => keyLevels(),
  };
})();
