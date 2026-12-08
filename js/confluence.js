/* Wick — "Binance Macro Confluence Structure Engine v2" (Confluence S&R v2), ported from the user's Pine v6 script.

   Faithful port of the original logic, bar by bar:
   1. break engine runs first against the levels drawn on the previous bar (close-beyond-confirmed or touch)
   2. confirmed-bar pivot ingestion into a rolling pool (body + wick share one id → counts once)
   3. candidates = pivot pool + completed D/W/M closes at the configured offsets (minus tombstoned macro keys)
   4. greedy clustering, weight = number of DISTINCT source ids
   5. top N clusters with weight ≥ min become the drawn/watched set
   6. drawn on the last bar: lines + "Count: n (Pivots x2, 1D, 7W)" labels, optional zone boxes
   Breaks of drawn levels fire one combined alert at bar close.

   Performance: history is simulated once and cached; each live tick only re-runs the forming bar. */
'use strict';

(() => {
  const COL = { red: '#F23645', orange: '#FF9800', green: '#4CAF50', yellow: '#FFEB3B' };
  const MAX_OFF = 500, DEAD_KEY_MAX = 300, DEAD_KEY_AGE = 2000;
  const TF_SEC = { D: 86400, W: 604800, M: 2628003 }; // Pine timeframe.in_seconds values

  /** Pine f_parseOffsets: up to 20 entries, invalid / out-of-range → -1 (keeps positions aligned) */
  function parseOffsets(csv) {
    return String(csv ?? '').split(',').slice(0, 20).map((x) => {
      const t = x.replace(/ /g, '');
      const f = t === '' ? NaN : Number(t);
      const off = isFinite(f) ? Math.trunc(f) : -1;
      return off >= 1 && off <= MAX_OFF ? off : -1;
    });
  }
  const hasTok = (hay, tok) => hay.includes('|' + tok + '|');

  /** ta.pivothigh / ta.pivotlow(src, w, w) evaluated on bar i (pivot candle is i - w) */
  function pivot(bars, i, w, isHigh) {
    const c = i - w;
    if (c - w < 0) return null;
    const v = isHigh ? bars[c].high : bars[c].low;
    for (let k = 1; k <= w; k++) {
      const l = isHigh ? bars[c - k].high : bars[c - k].low, r = isHigh ? bars[c + k].high : bars[c + k].low;
      if (isHigh ? (l >= v || r > v) : (l <= v || r < v)) return null;
    }
    return v;
  }

  /** index of the higher-timeframe bar containing time t (last bar with start ≤ t) */
  function htfIndex(htf, t, cur) {
    let j = cur;
    while (j + 1 < htf.length && htf[j + 1].time <= t) j++;
    return htf.length && htf[0].time <= t ? j : -1;
  }

  function newState() {
    return { pvPrice: [], pvName: [], pvId: [], deadKeys: [], deadKeyBar: [], live: [], cur: { D: 0, W: 0, M: 0 } };
  }
  function clone(S) {
    return { pvPrice: S.pvPrice.slice(), pvName: S.pvName.slice(), pvId: S.pvId.slice(), deadKeys: S.deadKeys.slice(), deadKeyBar: S.deadKeyBar.slice(),
      live: S.live.map((l) => ({ ...l })), cur: { ...S.cur } };
  }

  /** one Pine execution on bar i. Returns the aggregated alert text (only when confirmed). */
  function step(S, env, i, confirmed) {
    const { bars, p, htf, offs, ok, mintick } = env;
    const bar = bars[i], g = p.groupingPct / 100;
    const touchMode = p.removalMode === 'Touch (intrabar)';
    let alertMsg = '';

    // 5. break engine against the committed (previous bar) drawn set
    for (let j = S.live.length - 1; j >= 0; j--) {
      const lv = S.live[j], L = lv.L;
      const brokenTouch = bar.low <= L && bar.high >= L;
      const prev = i > 0 ? bars[i - 1].close : null;
      const brokenClose = confirmed && prev != null && (bar.close > L) !== (prev > L);
      if (!(touchMode ? brokenTouch : brokenClose)) continue;
      for (const tk of lv.ids.split('|')) {
        if (tk && (tk[0] === 'H' || tk[0] === 'L')) {
          for (let q = S.pvId.length - 1; q >= 0; q--) {
            if (S.pvId[q] === tk && Math.abs(S.pvPrice[q] - L) / L <= g) { S.pvPrice.splice(q, 1); S.pvName.splice(q, 1); S.pvId.splice(q, 1); }
          }
        }
      }
      for (const kk of lv.keys.split('|')) if (kk && !S.deadKeys.includes(kk)) { S.deadKeys.push(kk); S.deadKeyBar.push(i); }
      alertMsg += (alertMsg ? ' ; ' : '') + `${L.toFixed(env.dec)} [Count ${lv.w}: ${lv.disp}]`;
      S.live.splice(j, 1);
    }
    while (S.deadKeys.length > DEAD_KEY_MAX) { S.deadKeys.shift(); S.deadKeyBar.shift(); }
    while (S.deadKeyBar.length && i - S.deadKeyBar[0] > DEAD_KEY_AGE) { S.deadKeys.shift(); S.deadKeyBar.shift(); }

    // 6. pivot ingestion (confirmed bars only)
    if (confirmed) {
      const w = p.pivotLookwindow, c = i - w;
      const pH = pivot(bars, i, w, true), pL = pivot(bars, i, w, false);
      if (pH != null) { const id = 'H' + i; S.pvPrice.push(Math.max(bars[c].open, bars[c].close), pH); S.pvName.push('PivotBody', 'PivotWick'); S.pvId.push(id, id); }
      if (pL != null) { const id = 'L' + i; S.pvPrice.push(Math.min(bars[c].open, bars[c].close), pL); S.pvName.push('PivotBody', 'PivotWick'); S.pvId.push(id, id); }
      while (S.pvPrice.length > p.maxPivotsStored * 2) { S.pvPrice.shift(); S.pvName.shift(); S.pvId.shift(); }
    }

    // 7. candidates: pivots first, then completed HTF closes
    const cd = [];
    for (let k = 0; k < S.pvPrice.length; k++) cd.push({ p: S.pvPrice[k], name: S.pvName[k], id: S.pvId[k], key: '', mac: false });
    for (const [tf, suffix, macro] of [['D', 'D', false], ['W', 'W', true], ['M', 'M', true]]) {
      const arr = htf[tf];
      if (!ok[tf] || !arr || !arr.length) continue;
      const P = (S.cur[tf] = htfIndex(arr, bar.time, S.cur[tf]));
      if (P < 0) continue;
      for (const off of offs[tf]) {
        if (off <= 0 || P - off < 0) continue;
        const v = arr[P - off].close;
        const nm = off + suffix, key = nm + '@' + Math.round(v / mintick);
        if (S.deadKeys.includes(key)) continue;
        cd.push({ p: v, name: nm, id: nm, key, mac: macro });
      }
    }

    // 8. greedy clustering
    const cl = [];
    for (const c of cd) {
      const isPivot = c.key === '';
      let matched = false;
      for (const k of cl) {
        if (Math.abs(c.p - k.price) / k.price <= g) {
          k.price = (k.price * k.count + c.p) / (k.count + 1); k.count++;
          k.min = Math.min(k.min, c.p); k.max = Math.max(k.max, c.p);
          if (!hasTok(k.ids, c.id)) {
            k.ids += c.id + '|'; k.w++;
            if (isPivot) k.pivN++; else { k.keys += c.key + '|'; k.macDsp = k.macDsp ? k.macDsp + ', ' + c.name : c.name; }
          }
          if (c.mac) k.mac = true;
          matched = true; break;
        }
      }
      if (!matched) cl.push({ price: c.p, min: c.p, max: c.p, w: 1, count: 1, pivN: isPivot ? 1 : 0, ids: '|' + c.id + '|', keys: isPivot ? '|' : '|' + c.key + '|', macDsp: isPivot ? '' : c.name, mac: c.mac });
    }

    // 9. commit the drawn set: highest weight first, ties → earliest cluster
    S.live = [];
    const used = new Array(cl.length).fill(false);
    while (S.live.length < p.maxLevelsShown) {
      let best = -1, bestW = p.minWeight - 1;
      for (let j = 0; j < cl.length; j++) if (!used[j] && cl[j].w > bestW) { bestW = cl[j].w; best = j; }
      if (best < 0) break;
      used[best] = true;
      const k = cl[best];
      const pivPart = k.pivN === 0 ? '' : k.pivN === 1 ? 'Pivot' : 'Pivots x' + k.pivN;
      const disp = !pivPart ? k.macDsp : !k.macDsp ? pivPart : pivPart + ', ' + k.macDsp;
      S.live.push({ L: k.price, w: k.w, ids: k.ids, keys: k.keys, disp, mac: k.mac, min: k.min, max: k.max });
    }
    return confirmed ? alertMsg : '';
  }

  const def = {
    id: 'confluence', name: 'Binance Macro Confluence Structure Engine v2', short: 'Confluence S&R v2', group: 'Support & resistance', pane: 'overlay',
    legend: () => 'Confluence S&R v2', anySymbol: true, ttl: 30 * 60e3, fetchNote: 'HTF data',
    params: [
      { key: 'groupingPct', label: 'S&R Zone Cluster Tolerance (%)', type: 'float', def: 1.25, min: 0.05, step: 0.05, group: 'Clustering' },
      { key: 'minWeight', label: 'Min Confluence Count To Draw', type: 'int', def: 2, min: 1, max: 10, group: 'Clustering', tip: 'A level is drawn only when at least this many DISTINCT sources (pivot events / HTF closes) cluster together. Body+wick of the same pivot candle count as ONE source.' },
      { key: 'maxLevelsShown', label: 'Max Levels On Chart', type: 'int', def: 24, min: 1, max: 100, group: 'Clustering', tip: 'Highest-confluence levels win when there are more clusters than this. Break detection and alerts apply to exactly this drawn set.' },
      { key: 'pivotLookwindow', label: 'Local Pivot Search Window', type: 'int', def: 10, min: 2, max: 50, group: 'Pivot Sources' },
      { key: 'maxPivotsStored', label: 'Max Stored Pivot Events', type: 'int', def: 40, min: 4, max: 200, group: 'Pivot Sources', tip: 'Rolling pool: older pivot levels age out beyond this count so memory stays bounded.' },
      { key: 'dailyCsv', label: 'Daily close offsets (days ago)', type: 'text', def: '1,7,30,350', group: 'Macro Close Sources', tip: 'Comma-separated. 1 = the most recent COMPLETED daily close. Max 500. Ignored on chart timeframes above 1D.' },
      { key: 'weeklyCsv', label: 'Weekly close offsets (weeks ago)', type: 'text', def: '1,3,14,21,144', group: 'Macro Close Sources', tip: 'Comma-separated completed weekly closes back. Max 500. Ignored on chart timeframes above 1W.' },
      { key: 'monthlyCsv', label: 'Monthly close offsets (months ago)', type: 'text', def: '1,3,12,24', group: 'Macro Close Sources', tip: 'Comma-separated completed monthly closes back. Max 500. Ignored on chart timeframes above 1M.' },
      { key: 'removalMode', label: 'Level Removal Trigger', type: 'select', options: ['Close beyond (confirmed)', 'Touch (intrabar)'], def: 'Close beyond (confirmed)', group: 'Level Lifecycle', tip: 'Close beyond: removed only when a bar CLOSES across it; wick touches that bounce keep the level, gaps still count. Touch: any overlap of the bar range removes it immediately.' },
      { key: 'lineExtendLength', label: 'Right-Side Line Extension Length (Bars)', type: 'int', def: 35, min: 5, max: 100, group: 'Display' },
      { key: 'showZoneBoxes', label: 'Draw Cluster Zone Boxes', type: 'bool', def: false, group: 'Display', tip: 'Also shade each cluster from its lowest to highest member price.' },
      { key: 'fireAlerts', label: 'Alert When A Drawn Level Breaks', type: 'bool', def: true, group: 'Alerts', tip: 'Fires once at bar close while this chart is open; all breaks of that bar arrive as one combined message.' },
    ],
    plots: [],

    /** completed daily / weekly / monthly candles for the macro close sources */
    async fetch({ symbol }) {
      const [d, w, m] = await Promise.all(['1d', '1w', '1M'].map((iv) => W.data.loadBars(symbol, iv, null, 600).then((r) => r.bars).catch(() => null)));
      if (!d && !w && !m) throw new Error('could not load daily/weekly/monthly candles');
      return { D: d || [], W: w || [], M: m || [], v: Date.now() };
    },

    calc(bars, p, ctx) {
      const n = bars.length;
      if (n < 3) return { levels: [] };
      const cache = ctx.cache;
      const ext = ctx.ext && !ctx.ext.error ? ctx.ext : null;
      const tfSec = ctx.iv ? (ctx.iv.unit === 'M' ? TF_SEC.M : ctx.iv.sec) : 3600;
      const env = {
        bars, p, mintick: ctx.tick || 0.01, dec: ctx.decimals ?? 2,
        htf: ext ? { D: ext.D, W: ext.W, M: ext.M } : {},
        offs: { D: parseOffsets(p.dailyCsv), W: parseOffsets(p.weeklyCsv), M: parseOffsets(p.monthlyCsv) },
        ok: { D: tfSec <= TF_SEC.D, W: tfSec <= TF_SEC.W, M: tfSec <= TF_SEC.M },
      };
      const key = JSON.stringify(p) + '|' + (ext ? ext.v : 0) + '|' + bars[0].time + '|' + env.mintick;
      const fresh = cache.key !== key || !cache.snap || cache.upto > n - 2 || bars[cache.upto]?.time !== cache.uptoTime;
      if (fresh) {
        const S = newState();
        for (let i = 0; i < n - 1; i++) step(S, env, i, true);
        Object.assign(cache, { key, snap: S, upto: n - 2, uptoTime: bars[n - 2].time });
      } else {
        // bars that closed since last time: run them as confirmed, alert on breaks (live only, not in replay)
        while (cache.upto < n - 2) {
          const i = cache.upto + 1;
          const msg = step(cache.snap, env, i, true);
          cache.upto = i; cache.uptoTime = bars[i].time;
          if (msg && p.fireAlerts && !ctx.replay && W.alerts?.notify) W.alerts.notify(`${ctx.name}: Confluence S&R level broken @ ${msg}`.slice(0, 2800));
        }
      }
      const S2 = clone(cache.snap);
      step(S2, env, n - 1, false); // forming bar: not confirmed (like TradingView's realtime bar)
      return { levels: S2.live, n, macro: !!ext };
    },

    legendText(out, ind) {
      if (!out) return '';
      const nLv = out.levels?.length || 0;
      return `<span class="dim">${nLv} level${nLv === 1 ? '' : 's'}${out.macro ? '' : ind.ext?.error ? ' · pivots only (HTF data unavailable)' : ' · loading D/W/M closes…'}</span>`;
    },

    /** last-bar drawing: lines, labels, optional boxes */
    render(ctx, env, w, ind) {
      const out = ind.out; if (!out || !out.levels?.length || !w.bars.length) return;
      const ov = env.ov, n = w.bars.length, p = ind.params;
      const x1 = ov.ts.logicalToCoordinate(n - 1), x2 = ov.ts.logicalToCoordinate(n - 1 + p.lineExtendLength);
      if (x1 == null || x2 == null) return;
      const close = w.bars[n - 1].close;
      ctx.font = '11px ' + W.FONT; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      const placed = [];
      for (const lv of out.levels) {
        const y = ov.py(lv.L); if (y == null) continue;
        const above = lv.L > close;
        const col = above ? (lv.mac ? COL.red : COL.orange) : (lv.mac ? COL.green : COL.yellow);
        if (p.showZoneBoxes && lv.max > lv.min) {
          const yt = ov.py(lv.max), yb = ov.py(lv.min);
          if (yt != null && yb != null) {
            ctx.fillStyle = col; ctx.globalAlpha = 0.12; ctx.fillRect(x1, yt, x2 - x1, yb - yt);
            ctx.globalAlpha = 0.3; ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.strokeRect(x1, yt, x2 - x1, yb - yt); ctx.globalAlpha = 1;
          }
        }
        ctx.strokeStyle = col; ctx.lineWidth = lv.mac ? 4 : 2; ctx.setLineDash([]);
        ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke();
        const txt = `Count: ${lv.w} (${lv.disp})`, tw = ctx.measureText(txt).width;
        let lx = x2 + 4;
        const clamped = lx + tw > env.w - 4;
        if (clamped) lx = Math.max(4, env.w - tw - 8); // keep the label readable when the line runs off-screen
        let ly = y; while (placed.some((q) => Math.abs(q - ly) < 12 && clamped)) ly += 12;
        placed.push(ly);
        if (clamped) { ctx.fillStyle = 'rgba(10,12,16,.75)'; ctx.fillRect(lx - 3, ly - 7, tw + 6, 14); }
        ctx.fillStyle = col; ctx.fillText(txt, lx, ly + 0.5);
      }
    },
  };

  W.indicators.defs.push(def);
  W.indicators.byId.set(def.id, def);
  W.confluence = { parseOffsets, pivot, step, newState };
})();
