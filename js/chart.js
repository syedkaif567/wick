/* Wick — a single chart cell */
'use strict';

(() => {
  const LW = window.LightweightCharts;
  const TYPES = {
    candles: 'Candles', hollow: 'Hollow candles', heikin: 'Heikin Ashi', bars: 'Bars', line: 'Line', step: 'Step line',
    area: 'Area', baseline: 'Baseline', columns: 'Columns', hilo: 'High-Low',
    renko: 'Renko', linebreak: 'Line break', kagi: 'Kagi', pnf: 'Point & Figure', range: 'Range bars',
  };
  W.CHART_TYPES = TYPES;
  const TRANSFORMED = new Set(['renko', 'linebreak', 'kagi', 'pnf', 'range']);
  W.TRANSFORMED = TRANSFORMED;

  function heikin(bars) {
    const out = new Array(bars.length);
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const c = (b.open + b.high + b.low + b.close) / 4;
      const o = i ? (out[i - 1].open + out[i - 1].close) / 2 : (b.open + b.close) / 2;
      out[i] = { time: b.time, open: o, close: c, high: Math.max(b.high, o, c), low: Math.min(b.low, o, c) };
    }
    return out;
  }

  /** normalise an indicator's saved style with its definition defaults */
  function styleFor(def, saved = {}, legacyColors = {}) {
    const plots = {};
    for (const pl of def.plots) {
      const s = (saved.plots || {})[pl.key] || {};
      plots[pl.key] = { visible: s.visible ?? true, color: s.color || legacyColors[pl.key] || pl.color, width: s.width ?? pl.width ?? 2, lineStyle: s.lineStyle ?? pl.style ?? 0, lastValue: s.lastValue ?? null };
    }
    const levels = saved.levels || (def.levels || []).map((v) => ({ value: v, visible: true, color: null }));
    return { plots, levels, fill: saved.fill ?? true, fillColor: saved.fillColor || null, tf: saved.tf || null, labels: saved.labels ?? true };
  }
  W.indicatorStyleFor = styleFor;

  class ChartWidget {
    constructor(cell, cfg, index) {
      this.cell = cell; this.index = index;
      this.symbol = cfg.symbol || 'BTCUSDT';
      this.interval = cfg.interval || '1h';
      this.iv = W.parseInterval(this.interval) || W.parseInterval('1h');
      this.type = TYPES[cfg.type] ? cfg.type : 'candles';
      this.typeOpts = { ...W.chartTypes.defaults, ...(cfg.typeOpts || {}) };
      this.scaleMode = cfg.scaleMode ?? 0;
      this.invert = !!cfg.invert;
      this.indicators = (cfg.indicators || [{ id: 'vol' }]).filter((x) => W.indicators.byId.has(x.id)).map((x) => this.makeInd(x.id, x.params, x));
      this.compares = (cfg.compares || []).map((s) => ({ symbol: s }));
      this.raw = []; this.bars = []; this.base = null; this.exhausted = false; this.loading = false;
      this.dataVersion = 0; this.replay = null; this.replayPicking = false;
      this.unsub = null;
      this.build();
      this.load();
    }
    makeInd(id, params, saved = {}) {
      const def = W.indicators.byId.get(id);
      return { uid: W.uid(), id, params: { ...W.indicators.defaultsOf(def), ...(params || {}) }, hidden: !!saved.hidden, style: styleFor(def, saved.style, saved.colors) };
    }
    get synthetic() { return !!(W.indices && W.indices.is(this.symbol)); }
    get transformed() { return TRANSFORMED.has(this.type); }

    /* ---------- DOM + chart ---------- */
    build() {
      this.cell.innerHTML = '';
      this.host = W.el('div', { class: 'chart-host' });
      this.legend = W.el('div', { class: 'legend' });
      this.status = W.el('div', { class: 'chart-status' });
      this.cell.append(this.host, this.legend, this.status);
      this.chart = LW.createChart(this.host, this.chartOptions());
      this.chart.subscribeCrosshairMove(W.rafThrottle((p) => this.onCrosshair(p)));
      this.chart.timeScale().subscribeVisibleLogicalRangeChange((r) => this.onRange(r));
      this.chart.timeScale().subscribeVisibleTimeRangeChange((r) => W.bus.emit('time-range', { w: this, r }));
      this.overlay = new W.Overlay(this);
      this.host.addEventListener('contextmenu', (e) => { e.preventDefault(); W.app.contextMenu(e, this); });
      this.ro = new ResizeObserver(() => { this.overlay.sig = ''; this.buildPaneLegendsSoon(); });
      this.ro.observe(this.host);
    }
    chartOptions() {
      const v = (n) => W.cssVar(n);
      return {
        autoSize: true,
        layout: { background: { type: 'solid', color: v('--chart-bg') }, textColor: v('--text-dim'), fontFamily: W.FONT, fontSize: 11,
          panes: { separatorColor: v('--border'), separatorHoverColor: v('--accent-soft'), enableResize: true }, attributionLogo: this.index === 0 },
        grid: { vertLines: { color: W.settings.grid ? v('--grid') : 'transparent' }, horzLines: { color: W.settings.grid ? v('--grid') : 'transparent' } },
        crosshair: { mode: W.settings.magnetCrosshair ? 1 : 0, vertLine: { color: v('--crosshair'), labelBackgroundColor: v('--panel-3'), width: 1, style: 3 },
          horzLine: { color: v('--crosshair'), labelBackgroundColor: v('--panel-3'), width: 1, style: 3 } },
        rightPriceScale: { borderColor: v('--border'), mode: this.scaleMode, invertScale: this.invert, scaleMargins: { top: 0.08, bottom: 0.08 } },
        timeScale: { borderColor: v('--border'), timeVisible: true, secondsVisible: this.iv.sec < 60, rightOffset: 8, barSpacing: 7, minBarSpacing: 0.3,
          tickMarkFormatter: (t, type) => this.tickFmt(t, type) },
        localization: { timeFormatter: (t) => W.fmtDateTime(t, this.iv.sec < 60) },
        kineticScroll: { mouse: true, touch: true },
        handleScale: { axisPressedMouseMove: { time: true, price: true }, mouseWheel: true, pinch: true },
      };
    }
    fmtAxis(p) {
      if (this.symKind === 'cap' || Math.abs(p) >= 1e7) return W.fmtCompact(p);
      if (this.symKind === 'pct') return p.toFixed(2) + '%';
      return W.fmtPrice(p, this.decimals ?? 2);
    }
    tickFmt(t, type) {
      switch (type) {
        case 0: return W.dtf({ year: 'numeric' }).format(t * 1000);
        case 1: return W.dtf({ month: 'short' }).format(t * 1000);
        case 2: return W.dtf({ day: 'numeric' }).format(t * 1000);
        case 4: return W.dtf({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(t * 1000);
        default: return W.dtf({ hour: '2-digit', minute: '2-digit', hour12: false }).format(t * 1000);
      }
    }
    applyTheme() { this.chart.applyOptions(this.chartOptions()); this.rebuildSeries(); }
    destroy() {
      this.unsub?.(); this.compares.forEach((c) => c.unsub?.());
      this.stopReplay(true);
      this.ro.disconnect(); this.overlay.destroy(); this.chart.remove();
    }

    /* ---------- config persistence ---------- */
    config() {
      return { symbol: this.symbol, interval: this.interval, type: this.type, typeOpts: this.typeOpts, scaleMode: this.scaleMode, invert: this.invert,
        indicators: this.indicators.map((x) => ({ id: x.id, params: x.params, hidden: x.hidden, style: x.style })),
        compares: this.compares.map((c) => c.symbol) };
    }
    changed() { W.bus.emit('layout-changed'); }

    /* ---------- derived bars (Renko etc. are rebuilt from raw candles) ---------- */
    derive() {
      if (this.transformed) {
        const opts = this.typeOpts[this.type] || W.chartTypes.defaults[this.type];
        this.bars = W.chartTypes.transforms[this.type](this.raw, opts);
      } else this.bars = this.raw;
    }

    /* ---------- loading ---------- */
    async load() {
      const token = this.loadToken = {};
      this.unsub?.(); this.unsub = null;
      this.stopReplay(true);
      this.loading = true; this.exhausted = false;
      const meta = W.data.symbol(this.symbol);
      const im = W.indices?.meta(this.symbol);
      this.symKind = im ? im.kind : null;
      this.decimals = meta ? W.decimalsFromTick(meta.tick) : im?.kind === 'pct' ? 3 : 2;
      this.isTradfi = !!(W.tradfi && W.tradfi.is(this.symbol));
      this.setStatus((this.synthetic && im?.kind !== 'ratio' ? 'Building ' : 'Loading ') + (im ? im.name : this.symbol) + '…');
      try {
        const { bars, base, exhausted } = await W.data.loadBars(this.symbol, this.interval, null, 800);
        if (token !== this.loadToken) return;
        if (!meta && bars.length && !im) { const c = bars[bars.length - 1].close; this.decimals = this.isTradfi && c >= 1 ? 2 : W.autoDecimals(c); }
        if (im?.kind === 'ratio' && bars.length) this.decimals = W.autoDecimals(bars[bars.length - 1].close) + 1;
        this.raw = bars; this.base = base; this.exhausted = exhausted;
        this.derive();
        this.rebuildSeries();
        this.chart.timeScale().applyOptions({ secondsVisible: this.iv.sec < 60 });
        this.chart.timeScale().scrollToRealTime();
        this.setStatus(bars.length ? '' : 'No data for this pair/interval');
        this.unsub = W.data.subscribeKlines(this.symbol, this.interval, (bar, closed) => this.onLive(bar, closed), { last: () => (this.replay ? this.replay.full : this.raw)[(this.replay ? this.replay.full : this.raw).length - 1] });
        this.loadCompares();
      } catch (e) {
        if (token !== this.loadToken) return;
        console.error(e);
        // never leave the previous symbol's candles on screen under the new name
        this.raw = []; this.bars = []; this.base = null;
        try { this.rebuildSeries(); } catch { /* chart not ready */ }
        const msg = String(e.message || e).replace(/\.$/, '');
        const hint = this.isTradfi || this.synthetic || e.code ? '' : ' Check your connection (Binance may be blocked on this network).';
        this.setStatus(`Could not load ${this.symbolName()}: ${msg}.${hint}`, true, e.alt ? { label: `Open ${e.alt.replace(/^TD:/, '')} instead`, fn: () => { W.app.setActive(this); W.app.loadSymbol(e.alt); } } : null);
      } finally {
        if (token === this.loadToken) this.loading = false;
      }
      this.updateLegend();
    }
    setStatus(msg, err, action) {
      this.status.textContent = msg;
      if (action) this.status.append(W.el('button', { class: 'btn small primary status-act', onclick: action.fn }, action.label));
      this.status.classList.toggle('show', !!msg); this.status.classList.toggle('err', !!err); this.status.classList.toggle('act', !!action);
    }

    async loadOlder() {
      if (this.loading || this.exhausted || !this.raw.length || this.replay) return;
      this.loading = true;
      const token = this.loadToken;
      try {
        const first = this.raw[0].time;
        const { bars, base, exhausted } = await W.data.loadBars(this.symbol, this.interval, first, 800);
        if (token !== this.loadToken) return;
        this.exhausted = exhausted;
        const older = bars.filter((b) => b.time < first);
        if (!older.length) { this.exhausted = true; return; }
        const ts = this.chart.timeScale(), r = ts.getVisibleLogicalRange();
        const before = this.bars.length;
        this.raw = older.concat(this.raw);
        if (this.base && base) this.base = base.filter((b) => b.time < this.base[0].time).concat(this.base);
        this.derive();
        this.setAllData();
        const added = this.bars.length - before;
        if (r && added > 0) ts.setVisibleLogicalRange({ from: r.from + added, to: r.to + added });
      } catch (e) { console.warn('older history', e); }
      finally { if (token === this.loadToken) this.loading = false; }
    }
    onRange(r) {
      if (r && r.from < 30) this.loadOlder();
      this.overlay.sig = '';
    }

    /* ---------- live updates ---------- */
    onLive(bar, closed) {
      let b = bar;
      if (!this.iv.native && !bar.synthetic) {
        const base = this.base || (this.base = []);
        const lb = base[base.length - 1];
        if (lb && lb.time === bar.time) base[base.length - 1] = bar; else if (!lb || bar.time > lb.time) base.push(bar);
        const bt = W.bucketStart(bar.time, this.iv);
        let i = base.length - 1; while (i > 0 && W.bucketStart(base[i - 1].time, this.iv) === bt) i--;
        b = W.data.aggregate(base.slice(i), this.iv)[0];
        if (base.length > 20000) this.base = base.slice(-10000);
      }
      const target = this.replay ? this.replay.full : this.raw;
      if (bar.synthetic) {
        const last = target[target.length - 1];
        if (last && last.time === b.time) { b = { ...last, close: b.close, high: Math.max(last.high, b.close), low: Math.min(last.low, b.close) }; }
        else if (last && b.time > last.time) b = { ...b, open: last.close, high: Math.max(last.close, b.close), low: Math.min(last.close, b.close) };
      }
      const isNew = this.mergeInto(target, b);
      if (this.replay || isNew === null) return;
      if (this.transformed) this.retransformSoon();
      else this.pushTail(isNew);
      W.bus.emit('bar-update', { w: this, bar: b, isNew });
    }
    retransformSoon = (() => { let t = null; return () => { if (t) return; t = setTimeout(() => { t = null; const r = this.chart.timeScale().getVisibleLogicalRange(); const n = this.bars.length; this.derive(); this.setAllData(); const d = this.bars.length - n; if (r && d && r.to >= n - 2) this.chart.timeScale().setVisibleLogicalRange({ from: r.from + d, to: r.to + d }); }, 400); }; })();
    mergeInto(arr, b) {
      const last = arr[arr.length - 1];
      if (!last || b.time > last.time) { arr.push(b); return true; }
      if (b.time === last.time) { arr[arr.length - 1] = b; return false; }
      return null;
    }

    /* ---------- series management ---------- */
    displayBars() { return this.type === 'heikin' ? heikin(this.bars) : this.bars; }
    mainData(db) {
      const up = W.cssVar('--up'), dn = W.cssVar('--down');
      switch (this.type) {
        case 'line': case 'step': case 'area': case 'baseline': return db.map((b) => ({ time: b.time, value: b.close }));
        case 'kagi': return db.map((b, i) => ({ time: b.time, value: b.close, color: b.close >= b.open ? up : dn }));
        case 'columns': return db.map((b, i) => ({ time: b.time, value: b.close, color: (i && b.close < db[i - 1].close ? dn : up) + 'cc' }));
        case 'hilo': return db.map((b) => ({ time: b.time, open: b.high, high: b.high, low: b.low, close: b.low }));
        case 'hollow': return db.map((b) => b.close >= b.open ? { ...b, color: 'rgba(0,0,0,0)' } : b);
        case 'pnf': return db.map((b) => b.close >= b.open ? { ...b, color: up + '22', borderColor: up } : { ...b, color: dn + '22', borderColor: dn });
        default: return db;
      }
    }
    createMain() {
      const up = W.cssVar('--up'), dn = W.cssVar('--down'), acc = W.cssVar('--accent');
      const pf = { type: 'custom', formatter: (p) => this.fmtAxis(p), minMove: this.symKind === 'cap' ? 1 : 1 / 10 ** this.decimals };
      const common = { priceFormat: pf, priceLineVisible: true, lastValueVisible: true };
      switch (this.type) {
        case 'line': return this.chart.addSeries(LW.LineSeries, { ...common, color: acc, lineWidth: 2, lastPriceAnimation: 1 });
        case 'step': return this.chart.addSeries(LW.LineSeries, { ...common, color: acc, lineWidth: 2, lineType: 1 });
        case 'kagi': return this.chart.addSeries(LW.LineSeries, { ...common, color: acc, lineWidth: 2, lineType: 1, crosshairMarkerVisible: false });
        case 'area': return this.chart.addSeries(LW.AreaSeries, { ...common, lineColor: acc, topColor: acc + '55', bottomColor: acc + '00', lineWidth: 2, lastPriceAnimation: 1 });
        case 'baseline': {
          const base = this.bars.length ? this.bars[Math.max(0, this.bars.length - 200)].close : 0;
          return this.chart.addSeries(LW.BaselineSeries, { ...common, baseValue: { type: 'price', price: base }, topLineColor: up, bottomLineColor: dn,
            topFillColor1: up + '44', topFillColor2: up + '05', bottomFillColor1: dn + '05', bottomFillColor2: dn + '44' });
        }
        case 'columns': return this.chart.addSeries(LW.HistogramSeries, { ...common, color: up });
        case 'bars': return this.chart.addSeries(LW.BarSeries, { ...common, upColor: up, downColor: dn, thinBars: false });
        case 'hilo': return this.chart.addSeries(LW.BarSeries, { ...common, upColor: acc, downColor: acc, openVisible: false, thinBars: false });
        case 'hollow': case 'pnf': return this.chart.addSeries(LW.CandlestickSeries, { ...common, upColor: up, downColor: dn, borderUpColor: up, borderDownColor: dn, wickUpColor: up, wickDownColor: dn });
        default: return this.chart.addSeries(LW.CandlestickSeries, { ...common, upColor: up, downColor: dn, borderVisible: false, wickUpColor: up, wickDownColor: dn });
      }
    }
    rebuildSeries() {
      for (const s of this._allSeries || []) { try { this.chart.removeSeries(s); } catch { /* */ } }
      this._allSeries = [];
      this.alertLines = [];
      this.mainSeries = this.createMain();
      this._allSeries.push(this.mainSeries);
      this.mainSeries.priceScale().applyOptions({ mode: this.scaleMode, invertScale: this.invert });
      for (const ind of this.indicators) this.createIndicatorSeries(ind);
      for (const c of this.compares) this.createCompareSeries(c);
      this.setAllData();
      this.layoutPanes();
      this.refreshAlertLines();
      this._markers = null; this.updateMarkers();
    }
    /** buy/sell arrows from user scripts, drawn on the main series */
    updateMarkers() {
      if (!this.mainSeries) return;
      const list = [];
      for (const ind of this.indicators) if (this.indVisible(ind) && ind.ext && ind.ext.markers) list.push(...ind.ext.markers);
      if (!list.length && !this._markers) return;
      if (!this._markers || this._markersFor !== this.mainSeries) { this._markers = LW.createSeriesMarkers(this.mainSeries, []); this._markersFor = this.mainSeries; }
      list.sort((a, b) => a.time - b.time);
      this._markers.setMarkers(list);
    }
    setAllData() {
      const db = this.displayBars();
      this.mainSeries.setData(this.mainData(db));
      for (const ind of this.indicators) this.setIndicatorData(ind);
      for (const c of this.compares) this.setCompareData(c);
      this.dataVersion++;
      this.updateLegend();
    }
    pushTail(isNew) {
      const db = this.displayBars();
      const md = this.mainData(db.slice(-2));
      try {
        if (this.type === 'heikin' && isNew && db.length > 1) this.mainSeries.update(md[0], true);
        this.mainSeries.update(md[md.length - 1]);
      } catch { this.mainSeries.setData(this.mainData(db)); }
      for (const ind of this.indicators) this.updateIndicatorTail(ind, isNew);
      this.dataVersion++;
      this.updateLegendIfIdle();
    }

    /* ---------- indicators ---------- */
    indVisible(ind) { return !ind.hidden && (!ind.style.tf || ind.style.tf[this.iv.unit] !== false); }
    indCtx(ind) {
      const meta = W.data.symbol(this.symbol);
      return { iv: this.iv, symbol: this.symbol, name: this.symbolName(), ext: ind && ind.ext, cache: ind ? (ind._cache || (ind._cache = {})) : {}, replay: !!this.replay,
        decimals: this.decimals, tick: meta ? meta.tick : 1 / 10 ** (this.decimals ?? 2) };
    }
    createIndicatorSeries(ind) {
      const def = W.indicators.byId.get(ind.id);
      ind.series = {}; ind.priceLines = [];
      if (def.custom || !def.plots.length) return;
      let pane = 0;
      if (def.pane === 'new') pane = this.chart.panes().length;
      const vis = this.indVisible(ind);
      def.plots.forEach((pl, k) => {
        const st = ind.style.plots[pl.key];
        const lastVal = st.lastValue ?? (pl.type !== 'dots' && (def.pane !== 'overlay' || k === 0));
        const opts = { color: st.color, lineWidth: st.width, lineStyle: st.lineStyle, priceLineVisible: false, lastValueVisible: vis && st.visible && lastVal && ind.style.labels,
          crosshairMarkerVisible: pl.type === 'line', visible: vis && st.visible, title: '' };
        if (def.pane === 'vol') { opts.priceScaleId = 'vol'; opts.lastValueVisible = false; opts.priceFormat = { type: 'volume' }; }
        if (def.pane === 'overlay') opts.priceFormat = { type: 'custom', formatter: (p) => this.fmtAxis(p), minMove: this.symKind === 'cap' ? 1 : 1 / 10 ** this.decimals };
        if (def.pane === 'new') opts.priceFormat = { type: 'custom', minMove: 1e-10, formatter: (v) => { const a = Math.abs(v); return a >= 1e4 ? W.fmtCompact(v) : a >= 100 ? v.toFixed(1) : a >= 1 || a === 0 ? v.toFixed(2) : v.toPrecision(3); } };
        if (def.format) opts.priceFormat = def.format;
        if (pl.scale) opts.priceScaleId = pl.scale;
        let s;
        if (pl.type === 'hist') s = this.chart.addSeries(LW.HistogramSeries, opts, pane);
        else if (pl.type === 'dots') s = this.chart.addSeries(LW.LineSeries, { ...opts, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: Math.max(1.2, st.width * 0.8) }, pane);
        else if (pl.type === 'step') s = this.chart.addSeries(LW.LineSeries, { ...opts, lineType: 1 }, pane);
        else s = this.chart.addSeries(LW.LineSeries, opts, pane);
        if (k === 0 && def.pane === 'new') pane = s.getPane().paneIndex();
        ind.series[pl.key] = s;
        this._allSeries.push(s);
      });
      if (def.pane === 'vol') this.chart.priceScale('vol', 0).applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      if (def.pane === 'new') {
        const first = ind.series[def.plots[0].key];
        first.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: 0.08 } });
        for (const lv of ind.style.levels) {
          if (!lv.visible || !isFinite(lv.value)) continue;
          ind.priceLines.push(first.createPriceLine({ price: +lv.value, color: lv.color || W.cssVar('--text-faint'), lineWidth: 1, lineStyle: 2, axisLabelVisible: false }));
        }
        if (def.plots.some((p) => p.scale === 'cum')) this.chart.priceScale('cum', pane).applyOptions({ visible: false });
      }
    }
    computeInd(ind) {
      const def = W.indicators.byId.get(ind.id);
      if (def.fetch) this.ensureExt(ind, def);
      ind.out = def.calc(this.bars, ind.params, this.indCtx(ind));
      return ind.out;
    }
    /** async data indicators (open interest, funding, long/short) */
    ensureExt(ind, def, force) {
      if (!this.bars.length || (this.synthetic && !def.anySymbol)) return;
      const key = def.ttl ? `${this.symbol}|${this.interval}` : `${this.symbol}|${this.interval}|${this.bars[0].time}|${JSON.stringify(ind.params)}`;
      const stale = ind.extAt && Date.now() - ind.extAt > (def.live ? 1000 : def.ttl || Math.max(60e3, Math.min(this.iv.sec * 1000, 300e3)));
      if (!force && ind.extKey === key && !stale) return;
      if (ind.extLoading === key) return;
      ind.extLoading = key;
      def.fetch({ symbol: this.symbol, iv: this.iv, bars: this.bars, params: ind.params }).then((ext) => {
        ind.extLoading = null;
        if (!this.indicators.includes(ind)) return;
        ind.ext = ext; ind.extKey = key; ind.extAt = Date.now();
        this.setIndicatorData(ind, true); if (ext && (ext.markers || ind._hadMarkers)) { ind._hadMarkers = !!ext.markers?.length; this.updateMarkers(); } this.updateLegend();
      }, (e) => { ind.extLoading = null; ind.extKey = key; ind.extAt = Date.now(); ind.ext = { error: e.message || String(e) }; this.updateLegend(); });
    }
    plotData(ind, pl, out) {
      const arr = out[pl.key]; if (!arr) return [];
      const shift = pl.shiftKey ? (out.shifts?.[pl.shiftKey] || 0) : 0;
      const colors = out.colors?.[pl.key];
      const bars = this.bars, n = bars.length, step = this.iv.sec;
      const res = [];
      for (let i = 0; i < n; i++) {
        const j = i + shift;
        if (j < 0) continue;
        const time = j < n ? bars[j].time : bars[n - 1].time + (j - n + 1) * step;
        const v = arr[i];
        if (v == null || !isFinite(v)) { if (j < n) res.push({ time }); continue; }
        const pt = { time, value: v };
        if (colors && colors[i]) pt.color = colors[i];
        res.push(pt);
      }
      return res;
    }
    setIndicatorData(ind, skipFetch) {
      const def = W.indicators.byId.get(ind.id);
      const out = skipFetch ? (ind.out = def.calc(this.bars, ind.params, this.indCtx(ind))) : this.computeInd(ind);
      for (const pl of def.plots) ind.series[pl.key]?.setData(this.plotData(ind, pl, out));
    }
    updateIndicatorTail(ind, isNew) {
      const def = W.indicators.byId.get(ind.id);
      if (def.custom) { this.computeInd(ind); return; }
      if (def.fetch && (isNew || def.live)) this.ensureExt(ind, def);
      const out = this.computeInd(ind);
      const n = this.bars.length;
      for (const pl of def.plots) {
        const s = ind.series[pl.key]; if (!s) continue;
        if (pl.shiftKey && out.shifts?.[pl.shiftKey]) { s.setData(this.plotData(ind, pl, out)); continue; }
        const pushAt = (i) => {
          const v = out[pl.key][i], time = this.bars[i].time;
          const pt = v == null || !isFinite(v) ? { time } : { time, value: v };
          const c = out.colors?.[pl.key]?.[i]; if (c && pt.value != null) pt.color = c;
          return pt;
        };
        try {
          if (isNew && n > 1) s.update(pushAt(n - 2), true);
          s.update(pushAt(n - 1));
        } catch { s.setData(this.plotData(ind, pl, out)); }
      }
    }
    addIndicator(id, params, saved) {
      const def = W.indicators.byId.get(id); if (!def) return;
      const ind = this.makeInd(id, params, saved);
      this.indicators.push(ind);
      this.createIndicatorSeries(ind);
      this.setIndicatorData(ind);
      this.layoutPanes();
      this.legendBuilt = false; this.updateLegend(); this.changed();
      this.overlay.sig = '';
      return ind;
    }
    removeIndicator(uid) {
      const i = this.indicators.findIndex((x) => x.uid === uid); if (i < 0) return;
      const ind = this.indicators[i];
      for (const s of Object.values(ind.series || {})) { this.chart.removeSeries(s); this._allSeries.splice(this._allSeries.indexOf(s), 1); }
      this.indicators.splice(i, 1);
      this.layoutPanes();
      this.updateMarkers();
      this.legendBuilt = false; this.updateLegend(); this.changed(); this.overlay.sig = '';
    }
    updateIndicator(uid, params, style) {
      const ind = this.indicators.find((x) => x.uid === uid); if (!ind) return;
      if (params) ind.params = { ...ind.params, ...params };
      if (style) ind.style = style;
      ind.extKey = null;
      this.rebuildSeries(); this.legendBuilt = false; this.updateLegend(); this.changed();
    }
    toggleIndicator(uid) {
      const ind = this.indicators.find((x) => x.uid === uid); if (!ind) return;
      ind.hidden = !ind.hidden;
      this.rebuildSeries(); this.updateLegend(); this.changed(); this.overlay.sig = '';
    }
    layoutPanes() {
      const panes = this.chart.panes();
      panes.forEach((p, i) => p.setStretchFactor(i === 0 ? 3.2 : 1));
      this.buildPaneLegendsSoon();
    }
    buildPaneLegendsSoon = W.rafThrottle(() => this.buildPaneLegends());
    paneSig() { return this.chart.panes().map((p) => p.getHeight()).join(','); }

    /* ---------- compare overlays ---------- */
    createCompareSeries(c) {
      const palette = ['#f5c84c', '#b67cff', '#2ed3b7', '#ff9f43', '#ff7ac6'];
      c.color = c.color || palette[this.compares.indexOf(c) % palette.length];
      c.series = this.chart.addSeries(LW.LineSeries, { color: c.color, lineWidth: 2, priceLineVisible: false, title: (W.indices?.meta(c.symbol)?.name) || c.symbol.replace(/USDT$/, '') });
      this._allSeries.push(c.series);
    }
    setCompareData(c) { if (c.bars && c.series) c.series.setData(c.bars.map((b) => ({ time: b.time, value: b.close }))); }
    async loadCompares() {
      for (const c of this.compares) {
        c.unsub?.();
        try {
          const { bars } = await W.data.loadBars(c.symbol, this.interval, null, Math.min(this.raw.length, 1000));
          c.bars = bars; this.setCompareData(c);
          c.unsub = W.data.subscribeKlines(c.symbol, this.interval, (bar) => {
            if (bar.synthetic && c.bars && c.bars.length && bar.time === c.bars[c.bars.length - 1].time) { const l = c.bars[c.bars.length - 1]; bar = { ...l, close: bar.close, high: Math.max(l.high, bar.close), low: Math.min(l.low, bar.close) }; }
            if (!c.bars || (!this.iv.native && !bar.synthetic)) return;
            const isNew = this.mergeInto(c.bars, bar);
            if (isNew !== null) try { c.series.update({ time: bar.time, value: bar.close }); } catch { /* */ }
          });
        } catch (e) { W.toast('Compare failed: ' + c.symbol, 'err'); }
      }
    }
    addCompare(symbol) {
      if (symbol === this.symbol || this.compares.some((c) => c.symbol === symbol)) return;
      const c = { symbol };
      this.compares.push(c);
      this.createCompareSeries(c);
      if (this.scaleMode !== 2) this.setScaleMode(2);
      this.loadCompares(); this.legendBuilt = false; this.updateLegend(); this.changed();
    }
    removeCompare(symbol) {
      const i = this.compares.findIndex((c) => c.symbol === symbol); if (i < 0) return;
      const c = this.compares[i]; c.unsub?.();
      this.chart.removeSeries(c.series); this._allSeries.splice(this._allSeries.indexOf(c.series), 1);
      this.compares.splice(i, 1);
      if (!this.compares.length && this.scaleMode === 2) this.setScaleMode(0);
      this.legendBuilt = false; this.updateLegend(); this.changed();
    }

    /* ---------- public setters ---------- */
    setSymbol(sym) { if (sym === this.symbol) return; this.symbol = sym; this.overlay.select(null); this.indicators.forEach((i) => { i.ext = null; i.extKey = null; }); this.load(); this.changed(); }
    setInterval(code) {
      const iv = W.parseInterval(code); if (!iv) { W.toast('Unsupported interval: ' + code, 'err'); return false; }
      if (iv.code === this.interval) return true;
      this.interval = iv.code; this.iv = iv; this.indicators.forEach((i) => { i.ext = null; i.extKey = null; }); this.load(); this.changed(); return true;
    }
    setType(t, opts) {
      const wasT = this.transformed;
      this.type = t;
      if (opts) this.typeOpts = { ...this.typeOpts, [t]: opts };
      this.derive();
      this.rebuildSeries();
      if (wasT !== this.transformed || this.transformed) this.chart.timeScale().scrollToRealTime();
      this.changed();
    }
    setScaleMode(m) { this.scaleMode = m; this.mainSeries.priceScale().applyOptions({ mode: m }); this.changed(); this.overlay.sig = ''; }
    setInvert(v) { this.invert = v; this.mainSeries.priceScale().applyOptions({ invertScale: v }); this.changed(); }

    /* ---------- alerts on chart ---------- */
    refreshAlertLines() {
      if (!this.mainSeries) return;
      for (const l of this.alertLines || []) { try { this.mainSeries.removePriceLine(l); } catch { /* */ } }
      this.alertLines = [];
      for (const a of W.alerts.list()) {
        if (a.symbol !== this.symbol || !a.active || (a.kind && a.kind !== 'price')) continue;
        this.alertLines.push(this.mainSeries.createPriceLine({ price: a.price, color: W.cssVar('--warn'), lineWidth: 1, lineStyle: 1, axisLabelVisible: true, title: '⏰ ' + (a.cond === 'above' ? '≥' : a.cond === 'below' ? '≤' : '×') }));
      }
    }

    /* ---------- custom overlay rendering ---------- */
    renderCustom(ctx, env) {
      const ov = env.ov;
      if (W.settings.sessionBreaks && this.iv.sec < 86400 && !this.transformed) this.drawSessionBreaks(ctx, env);
      for (const ind of this.indicators) {
        if (!this.indVisible(ind)) continue;
        const def = W.indicators.byId.get(ind.id);
        if (def.fill && ind.out && ind.style.fill) this.drawFill(ctx, ov, ind, def);
        if (def.custom === 'vpvr') this.drawVPVR(ctx, env, ind);
        if (def.custom === 'pivots') this.drawPivots(ctx, env, ind);
        if (def.render && ind.out) def.render(ctx, env, this, ind);
      }
      if (W.settings.liqBubbles && !this.synthetic) this.drawLiqs(ctx, env);
    }
    drawSessionBreaks(ctx, env) {
      const ov = env.ov, r = ov.ts.getVisibleLogicalRange(); if (!r) return;
      const from = Math.max(1, Math.floor(r.from)), to = Math.min(this.bars.length - 1, Math.ceil(r.to));
      const period = this.iv.sec >= 3600 ? 604800 : 86400, off = period === 604800 ? 4 * 86400 : 0;
      ctx.strokeStyle = W.cssVar('--border-2'); ctx.lineWidth = 1; ctx.setLineDash([3, 4]);
      for (let i = from; i <= to; i++) {
        if (Math.floor((this.bars[i].time - off) / period) === Math.floor((this.bars[i - 1].time - off) / period)) continue;
        const x = Math.round(ov.ts.logicalToCoordinate(i)) + 0.5;
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, env.h); ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    drawLiqs(ctx, env) {
      const ov = env.ov; const list = W.futures?.liqsFor(this.symbol); if (!list || !list.length) return;
      for (const l of list) {
        const x = ov.tx(W.bucketStart(Math.floor(l.t / 1000), this.iv)), y = ov.py(l.p);
        if (x == null || y == null) continue;
        const r = W.clamp(Math.sqrt(l.usd) / 18, 3, 26);
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = l.side === 'long' ? 'rgba(255,92,122,.35)' : 'rgba(60,207,145,.35)'; ctx.fill();
        ctx.strokeStyle = l.side === 'long' ? '#ff5c7a' : '#3ccf91'; ctx.lineWidth = 1; ctx.stroke();
        if (r > 12) { ctx.fillStyle = '#fff'; ctx.font = '10px ' + W.FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('$' + W.fmtCompact(l.usd), x, y); }
      }
    }
    drawFill(ctx, ov, ind, def) {
      const [ka, kb, col0] = def.fill, out = ind.out;
      const col = ind.style.fillColor || col0;
      if (!ind.style.plots[ka]?.visible && !ind.style.plots[kb]?.visible) return;
      const A = out[ka], B = out[kb]; if (!A || !B) return;
      const pa = def.plots.find((p) => p.key === ka), shift = pa.shiftKey ? out.shifts?.[pa.shiftKey] || 0 : 0;
      const r = ov.ts.getVisibleLogicalRange(); if (!r) return;
      const from = Math.max(0, Math.floor(r.from) - shift - 2), to = Math.min(A.length - 1, Math.ceil(r.to) - shift + 2);
      const segs = []; let cur = null;
      for (let i = from; i <= to; i++) {
        if (A[i] == null || B[i] == null) { cur = null; continue; }
        const x = ov.ts.logicalToCoordinate(i + shift), ya = ov.py(A[i]), yb = ov.py(B[i]);
        if (x == null || ya == null || yb == null) { cur = null; continue; }
        const bull = A[i] >= B[i];
        if (!cur || (col === 'cloud' && cur.bull !== bull)) { cur = { bull, pts: [] }; segs.push(cur); }
        cur.pts.push([x, ya, yb]);
      }
      for (const s of segs) {
        if (s.pts.length < 2) continue;
        ctx.fillStyle = col === 'cloud' ? (s.bull ? 'rgba(60,207,145,.13)' : 'rgba(255,92,122,.13)') : col;
        ctx.beginPath(); ctx.moveTo(s.pts[0][0], s.pts[0][1]);
        for (const p of s.pts) ctx.lineTo(p[0], p[1]);
        for (let i = s.pts.length - 1; i >= 0; i--) ctx.lineTo(s.pts[i][0], s.pts[i][2]);
        ctx.closePath(); ctx.fill();
      }
    }
    drawPivots(ctx, env, ind) {
      const ov = env.ov, out = ind.out; if (!out || !out.levels) return;
      ctx.font = '10px ' + W.FONT; ctx.textBaseline = 'bottom'; ctx.textAlign = 'left';
      for (const seg of out.levels) {
        const x1 = ov.tx(seg.from), x2 = ov.tx(seg.to);
        if (x1 == null || x2 == null || x2 < 0 || x1 > env.w) continue;
        for (const [name, price] of Object.entries(seg.lv)) {
          const y = ov.py(price); if (y == null) continue;
          ctx.strokeStyle = name === 'P' ? '#f5c84c' : name.startsWith('R') ? '#ff5c7a' : '#3ccf91';
          ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke();
          if (ind.style.labels) { ctx.fillStyle = ctx.strokeStyle; ctx.fillText(name, x1 + 2, y - 1); }
        }
      }
    }
    drawVPVR(ctx, env, ind) {
      const ov = env.ov, r = ov.ts.getVisibleLogicalRange(); if (!r || !this.bars.length) return;
      const from = Math.max(0, Math.floor(r.from)), to = Math.min(this.bars.length - 1, Math.ceil(r.to));
      W.drawProfile(ctx, ov, this.bars, from, to, ind.params, env.w, env.w);
    }

    /* ---------- legend ---------- */
    onCrosshair(p) {
      this.hoverIdx = p && p.time != null ? W.bsearch(this.bars, p.time) : -1;
      this.updateLegend();
      W.bus.emit('crosshair', { w: this, p });
    }
    updateLegendIfIdle() { if (this.hoverIdx == null || this.hoverIdx < 0) this.updateLegendThrottled(); }
    updateLegendThrottled = W.rafThrottle(() => this.updateLegend());
    symbolName() {
      const tm = W.tradfi?.meta(this.symbol); if (tm) return tm.name;
      const meta = W.data.symbol(this.symbol);
      if (meta) return `${meta.b}/${meta.q}`;
      return W.indices?.meta(this.symbol)?.name || this.symbol;
    }
    updateLegend() {
      const i = this.hoverIdx >= 0 ? this.hoverIdx : this.bars.length - 1;
      const b = this.bars[i];
      const dec = this.decimals;
      if (!this.legendBuilt) this.buildLegend();
      this.lg.sym.textContent = this.symbolName();
      this.lg.iv.textContent = W.intervalLabel(this.interval) + (this.iv.native ? '' : ' ✦') + (this.transformed ? ' · ' + TYPES[this.type] : '');
      const im = W.indices?.meta(this.symbol), tm = W.tradfi?.meta(this.symbol);
      this.lg.ex.textContent = this.replay ? 'REPLAY' : tm ? `${tm.desc}${tm.ex ? ' · ' + tm.ex : ''} · Twelve Data` : im ? (im.kind === 'ratio' ? 'Ratio' : im.calibrated ? 'Index · matched to TV' : 'Index · right-click to match TV') : 'Binance';
      this.lg.ex.title = im ? im.desc : '';
      this.lg.ex.classList.toggle('replay', !!this.replay);
      if (b) {
        const prev = this.bars[i - 1];
        const chg = prev ? (b.close / prev.close - 1) * 100 : 0;
        const cls = b.close >= b.open ? 'up' : 'down';
        const f = (v) => this.fmtAxis(v);
        this.lg.ohlc.className = 'ohlc ' + cls;
        this.lg.ohlc.innerHTML = `<i>O</i>${f(b.open)} <i>H</i>${f(b.high)} <i>L</i>${f(b.low)} <i>C</i>${f(b.close)} <b>${W.fmtPct(chg)}</b>${this.synthetic ? '' : ` <i>V</i>${W.fmtCompact(b.volume)}`}`;
      } else this.lg.ohlc.innerHTML = '';
      void dec;
      for (const ind of this.indicators) {
        const row = this.lg.rows.get(ind.uid); if (!row) { this.legendBuilt = false; return this.updateLegend(); }
        const def = W.indicators.byId.get(ind.id);
        let html;
        if (def.legendText) html = def.legendText(ind.out, ind);
        else if (ind.ext && ind.ext.error) html = `<span class="dim">${def.fetchNote || 'data unavailable'}: ${ind.ext.error}</span>`;
        else if (def.fetch && !ind.ext && !this.synthetic) html = '<span class="dim">loading…</span>';
        else if (def.fetch && this.synthetic && !def.anySymbol) html = '<span class="dim">n/a for indices</span>';
        else html = def.plots.map((pl) => {
          const st = ind.style.plots[pl.key]; if (!st.visible) return '';
          const arr = ind.out?.[pl.key]; if (!arr) return '';
          const shift = pl.shiftKey ? ind.out.shifts?.[pl.shiftKey] || 0 : 0;
          const v = arr[i - shift];
          return v == null ? '' : `<span style="color:${st.color}">${def.pane === 'overlay' ? this.fmtAxis(v) : (def.fmt ? def.fmt(v) : W.fmtCompact(v))}</span>`;
        }).filter(Boolean).join(' ');
        row.vals.innerHTML = this.indVisible(ind) ? html : '';
        row.el.classList.toggle('off', !this.indVisible(ind));
      }
      for (const c of this.compares) {
        const row = this.lg.rows.get('cmp:' + c.symbol); if (!row) { this.legendBuilt = false; return this.updateLegend(); }
        const cb = c.bars && b ? c.bars[W.bsearch(c.bars, b.time)] : null;
        row.vals.innerHTML = cb ? `<span style="color:${c.color}">${W.fmtPrice(cb.close, W.autoDecimals(cb.close))}</span>` : '';
      }
    }
    buildLegend() {
      this.legendBuilt = true;
      this.legend.innerHTML = '';
      const head = W.el('div', { class: 'lg-head' });
      const sym = W.el('button', { class: 'lg-sym', title: 'Change symbol', onclick: () => { W.app.setActive(this); W.app.openSearch(); } });
      const iv = W.el('span', { class: 'lg-iv' }), ex = W.el('span', { class: 'lg-ex' });
      const ohlc = W.el('span', { class: 'ohlc' });
      head.append(sym, iv, ex, ohlc);
      const collapse = W.el('button', { class: 'lg-collapse', title: 'Collapse indicator list', html: W.icon('chevron'), onclick: () => { this.legend.classList.toggle('collapsed'); } });
      this.legend.append(head);
      this.lg = { sym, iv, ex, ohlc, rows: new Map() };
      const mkRow = (key, label, ind, onX) => {
        const vals = W.el('span', { class: 'lg-vals' });
        const def = ind && W.indicators.byId.get(ind.id);
        const el = W.el('div', { class: 'lg-row' + (def && def.pane === 'new' ? ' pane' : '') },
          W.el('span', { class: 'lg-name', ondblclick: ind && def.params.length ? () => W.app.indicatorSettings(this, ind) : null }, label), vals,
          W.el('span', { class: 'lg-actions' },
            ind && W.el('button', { title: 'Show/Hide', html: W.icon(ind.hidden ? 'eyeOff' : 'eye'), onclick: () => this.toggleIndicator(ind.uid) }),
            ind && W.el('button', { title: 'Settings', html: W.icon('gear'), onclick: () => W.app.indicatorSettings(this, ind) }),
            ind && def.plots.length > 0 && W.el('button', { title: 'Alert on this indicator', html: W.icon('bell'), onclick: () => W.app.indicatorAlert(this, ind) }),
            ind && W.el('button', { title: 'More', html: W.icon('dots'), onclick: (e) => W.app.indicatorMenu(e.currentTarget, this, ind) }),
            W.el('button', { title: 'Remove', html: W.icon('x'), onclick: onX })));
        this.lg.rows.set(key, { el, vals });
        return el;
      };
      let overlayCount = 0;
      for (const ind of this.indicators) {
        const def = W.indicators.byId.get(ind.id);
        const shown = def.params.filter((p) => p.type !== 'select' || p.key === 'anchor' || p.key === 'kind').slice(0, 4).map((p) => ind.params[p.key]);
        const lbl = def.legend ? def.legend(ind.params) : def.short + (shown.length ? ' ' + shown.join(' ') : '');
        const row = mkRow(ind.uid, lbl, ind, () => this.removeIndicator(ind.uid));
        if (def.pane !== 'new') { this.legend.append(row); overlayCount++; }
      }
      for (const c of this.compares) { this.legend.append(mkRow('cmp:' + c.symbol, '⇄ ' + ((W.indices?.meta(c.symbol)?.name) || c.symbol), null, () => this.removeCompare(c.symbol))); overlayCount++; }
      if (overlayCount > 2) head.append(collapse);
      this.buildPaneLegends();
      this.updateLegend();
    }
    buildPaneLegends() {
      W.$$('.pane-legend', this.cell).forEach((n) => n.remove());
      if (!this.lg) return;
      const panes = this.chart.panes();
      for (const ind of this.indicators) {
        const def = W.indicators.byId.get(ind.id);
        if (def.pane !== 'new') continue;
        const row = this.lg.rows.get(ind.uid)?.el; const s = Object.values(ind.series || {})[0];
        if (!row || !s) continue;
        const paneIdx = s.getPane().paneIndex();
        let top = 0;
        for (let k = 0; k < paneIdx; k++) top += panes[k].getHeight() + 1;
        this.cell.append(W.el('div', { class: 'pane-legend', style: { top: (top + 4) + 'px' } }, row));
      }
    }

    /* ---------- bar replay (operates on raw candles) ---------- */
    startReplayPick() {
      if (!this.bars.length) return;
      this.replayPicking = true;
      this.setStatus('Bar Replay: click the bar to start from (Esc to cancel)');
      this.host.style.cursor = 'crosshair';
    }
    pickReplayAt(x) {
      this.replayPicking = false; this.setStatus('');
      const l = this.chart.timeScale().coordinateToLogical(x); if (l == null) return;
      const vi = W.clamp(Math.round(l), 0, this.bars.length - 1);
      const t = this.bars[vi].srcTime ?? this.bars[vi].time;
      let idx = W.bsearch(this.raw, t); if (idx < 0) idx = -idx - 2;
      idx = W.clamp(idx, 10, this.raw.length - 1);
      this.replay = { full: this.raw.slice(), idx, playing: false, speed: 2, timer: null };
      this.raw = this.replay.full.slice(0, idx + 1);
      this.derive(); this.setAllData();
      this.buildReplayBar();
      this.updateLegend();
    }
    buildReplayBar() {
      this.replayBar?.remove();
      const rp = this.replay;
      const play = W.el('button', { class: 'rp-play', title: 'Play/Pause (Space)', html: W.icon('play'), onclick: () => this.replayToggle() });
      const speed = W.el('select', { title: 'Speed', onchange: (e) => { rp.speed = +e.target.value; if (rp.playing) { this.replayToggle(); this.replayToggle(); } } },
        ...[0.5, 1, 2, 5, 10, 20, 50].map((v) => W.el('option', { value: v, selected: v === rp.speed }, v + ' bar/s')));
      this.replayInfo = W.el('span', { class: 'rp-info' });
      this.replayBar = W.el('div', { class: 'replay-bar' },
        W.el('span', { class: 'rp-label' }, 'Replay'),
        W.el('button', { title: 'Step back (←)', html: W.icon('stepBack'), onclick: () => this.replayBack() }),
        play,
        W.el('button', { title: 'Step forward (→)', html: W.icon('step'), onclick: () => this.replayStep() }),
        speed, this.replayInfo,
        W.el('button', { title: 'Jump to new start', html: W.icon('rewind'), onclick: () => { this.stopReplay(); this.startReplayPick(); } }),
        W.el('button', { class: 'rp-exit', title: 'Exit replay', onclick: () => this.stopReplay() }, 'Exit'));
      this.cell.append(this.replayBar);
      this.replayInfoUpdate();
    }
    replayInfoUpdate() { const rp = this.replay; if (rp && this.replayInfo) this.replayInfo.textContent = W.fmtDateTime(rp.full[rp.idx].time) + ` · ${rp.full.length - 1 - rp.idx} left`; }
    replayStep() {
      const rp = this.replay; if (!rp) return;
      if (rp.idx >= rp.full.length - 1) { this.replayToggle(false); W.toast('Replay reached the live bar'); return; }
      rp.idx++;
      this.raw.push(rp.full[rp.idx]);
      if (this.transformed) { this.derive(); this.setAllData(); } else this.pushTail(true);
      this.replayInfoUpdate();
      W.bus.emit('bar-update', { w: this, bar: rp.full[rp.idx], replay: true, isNew: true });
    }
    replayBack() {
      const rp = this.replay; if (!rp || rp.idx <= 10) return;
      rp.idx--; this.raw.pop(); this.derive(); this.setAllData(); this.replayInfoUpdate();
    }
    replayToggle(force) {
      const rp = this.replay; if (!rp) return;
      rp.playing = force ?? !rp.playing;
      clearInterval(rp.timer);
      if (rp.playing) rp.timer = setInterval(() => this.replayStep(), 1000 / rp.speed);
      W.$('.rp-play', this.replayBar).innerHTML = W.icon(rp.playing ? 'pause' : 'play');
    }
    stopReplay(silent) {
      this.replayPicking = false;
      const rp = this.replay; if (!rp) return;
      clearInterval(rp.timer);
      this.replay = null; this.replayBar?.remove(); this.replayBar = null;
      if (!silent) { this.raw = rp.full; this.derive(); this.setAllData(); this.chart.timeScale().scrollToRealTime(); this.updateLegend(); }
    }

    /* ---------- export ---------- */
    exportCSV() {
      const cols = ['time', 'datetime_utc', 'open', 'high', 'low', 'close', 'volume'];
      const extra = [];
      for (const ind of this.indicators) {
        const def = W.indicators.byId.get(ind.id);
        for (const pl of def.plots) if (ind.out?.[pl.key]) extra.push({ name: `${def.short}_${pl.title}`.replace(/[\s,]+/g, '_'), arr: ind.out[pl.key] });
      }
      const lines = [cols.concat(extra.map((e) => e.name)).join(',')];
      this.bars.forEach((b, i) => lines.push([b.time, new Date(b.time * 1000).toISOString(), b.open, b.high, b.low, b.close, b.volume ?? '', ...extra.map((e) => e.arr[i] ?? '')].join(',')));
      const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
      const a = W.el('a', { href: URL.createObjectURL(blob), download: `wick-${this.symbol.replace('/', '-')}-${this.interval}.csv` });
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      W.toast(`Exported ${this.bars.length} bars`, 'ok');
    }

    /* ---------- screenshot ---------- */
    screenshot() {
      const base = this.chart.takeScreenshot(true, false);
      const out = document.createElement('canvas'); out.width = base.width; out.height = base.height;
      const ctx = out.getContext('2d');
      ctx.drawImage(base, 0, 0);
      const scale = base.width / this.host.clientWidth;
      this.overlay.render(ctx, scale);
      ctx.save(); ctx.scale(scale, scale);
      ctx.font = '600 13px ' + W.FONT; ctx.fillStyle = W.cssVar('--text');
      ctx.fillText(`${this.symbolName()} · ${W.intervalLabel(this.interval)} · ${W.fmtDateTime(Date.now() / 1000)}`, 10, 18);
      ctx.restore();
      return out;
    }
  }

  /** shared volume-profile renderer (used by VPVR indicator and the fixed-range tool) */
  W.drawProfile = (ctx, ov, bars, from, to, p, rightX, maxSpan, leftAnchor) => {
    if (to <= from) return;
    let lo = Infinity, hi = -Infinity;
    for (let i = from; i <= to; i++) { lo = Math.min(lo, bars[i].low); hi = Math.max(hi, bars[i].high); }
    const rows = p.rows || 40, step = (hi - lo) / rows; if (!(step > 0)) return;
    const buy = new Float64Array(rows), sell = new Float64Array(rows);
    for (let i = from; i <= to; i++) {
      const b = bars[i];
      const a = Math.max(0, Math.floor((b.low - lo) / step)), z = Math.min(rows - 1, Math.floor((b.high - lo) / step));
      const share = 1 / (z - a + 1), tb = b.takerBuy || (b.volume || 0) / 2;
      for (let k = a; k <= z; k++) { buy[k] += tb * share; sell[k] += ((b.volume || 0) - tb) * share; }
    }
    const tot = Array.from(buy, (v, i) => v + sell[i]);
    const max = Math.max(...tot); if (!max) return;
    const poc = tot.indexOf(max);
    const target = tot.reduce((a, b) => a + b, 0) * (p.va || 70) / 100;
    let vaLo = poc, vaHi = poc, acc = tot[poc];
    while (acc < target && (vaLo > 0 || vaHi < rows - 1)) {
      const dn = vaLo > 0 ? tot[vaLo - 1] : -1, up = vaHi < rows - 1 ? tot[vaHi + 1] : -1;
      if (up >= dn) acc += tot[++vaHi]; else acc += tot[--vaLo];
    }
    const maxW = maxSpan * (p.width || 28) / 100;
    for (let k = 0; k < rows; k++) {
      const y1 = ov.py(lo + k * step), y2 = ov.py(lo + (k + 1) * step); if (y1 == null || y2 == null) continue;
      const hgt = Math.max(1, Math.abs(y1 - y2) - 1), y = Math.min(y1, y2) + 0.5;
      const inVA = k >= vaLo && k <= vaHi;
      const wb = (buy[k] / max) * maxW, ws = (sell[k] / max) * maxW;
      ctx.globalAlpha = inVA ? 0.5 : 0.22;
      if (leftAnchor != null) { ctx.fillStyle = '#3ccf91'; ctx.fillRect(leftAnchor, y, wb, hgt); ctx.fillStyle = '#ff5c7a'; ctx.fillRect(leftAnchor + wb, y, ws, hgt); }
      else { ctx.fillStyle = '#3ccf91'; ctx.fillRect(rightX - wb - ws, y, wb, hgt); ctx.fillStyle = '#ff5c7a'; ctx.fillRect(rightX - ws, y, ws, hgt); }
    }
    ctx.globalAlpha = 1;
    const py = ov.py(lo + (poc + 0.5) * step);
    if (py != null) {
      ctx.strokeStyle = '#f5c84c'; ctx.lineWidth = 1; ctx.setLineDash([4, 3]); ctx.beginPath();
      ctx.moveTo(leftAnchor ?? 0, py); ctx.lineTo(leftAnchor != null ? leftAnchor + maxSpan : rightX, py); ctx.stroke(); ctx.setLineDash([]);
    }
  };

  W.ChartWidget = ChartWidget;
})();
