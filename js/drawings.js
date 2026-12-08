/* Wick — drawing tools + overlay canvas (fills, volume profile, countdown) */
'use strict';

(() => {
  /* ---------- shared drawing store (per symbol, time-anchored → survives timeframe changes) ---------- */
  const all = W.store.get('drawings', {});
  const undo = [];
  const persist = W.debounce(() => W.store.set('drawings', all), 400);
  const DS = W.drawStore = {
    version: 0,
    list: (sym) => all[sym] || (all[sym] = []),
    snapshot(sym) { undo.push({ sym, data: JSON.stringify(DS.list(sym)) }); if (undo.length > 100) undo.shift(); },
    changed() { DS.version++; persist(); W.bus.emit('drawings-changed'); },
    undo() {
      const u = undo.pop(); if (!u) return false;
      all[u.sym] = JSON.parse(u.data); DS.changed(); return true;
    },
    clear(sym) { DS.snapshot(sym); all[sym] = []; DS.changed(); },
  };

  const TOOLS = {
    trend: { n: 2, label: 'Trend line' }, ray: { n: 2, label: 'Ray' }, extended: { n: 2, label: 'Extended line' },
    hline: { n: 1, label: 'Horizontal line' }, hray: { n: 1, label: 'Horizontal ray' }, vline: { n: 1, label: 'Vertical line' },
    channel: { n: 3, label: 'Parallel channel' }, rect: { n: 2, label: 'Rectangle' }, fib: { n: 2, label: 'Fib retracement' },
    long: { n: 1, label: 'Long position' }, short: { n: 1, label: 'Short position' }, measure: { n: 2, label: 'Measure' },
    text: { n: 1, label: 'Text note' }, arrow: { n: 2, label: 'Arrow' },
    frvp: { n: 2, label: 'Fixed range volume profile' }, avwap: { n: 1, label: 'Anchored VWAP' },
  };
  W.TOOLS = TOOLS;
  const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618];
  const FIB_COLORS = ['#8a93a6', '#ff5c7a', '#ff9f43', '#3ccf91', '#2ed3b7', '#5b9cff', '#8a93a6', '#b67cff', '#ff7ac6'];
  const SWATCHES = ['#5b9cff', '#3ccf91', '#ff5c7a', '#f5c84c', '#b67cff', '#ff9f43', '#e6e9ef', '#2ed3b7'];

  const distSeg = (px, py, x1, y1, x2, y2) => {
    const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0; t = W.clamp(t, 0, 1);
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  };
  /** extend segment to the box [0,w]x[0,h]; mode: 'ray' (from p1 through p2) or 'both' */
  function extend(x1, y1, x2, y2, w, h, mode) {
    const dx = x2 - x1, dy = y2 - y1;
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return [x1, y1, x2, y2];
    const big = (w + h) * 4 / Math.hypot(dx, dy);
    const ex2 = x1 + dx * big, ey2 = y1 + dy * big;
    if (mode === 'ray') return [x1, y1, ex2, ey2];
    return [x1 - dx * big, y1 - dy * big, ex2, ey2];
  }

  class Overlay {
    constructor(widget) {
      this.w = widget;
      this.host = widget.host;
      this.canvas = W.el('canvas', { class: 'overlay' });
      this.host.append(this.canvas);
      this.ctx = this.canvas.getContext('2d');
      this.tool = 'cursor';
      this.creating = null; // {d, step}
      this.drag = null;
      this.selected = null;
      this.hover = null;
      this.sig = '';
      this.block = false;
      this._bind();
      this._buildToolbar();
      this._loop = this._loop.bind(this);
      this.raf = requestAnimationFrame(this._loop);
    }
    destroy() { cancelAnimationFrame(this.raf); this.ac.abort(); this.canvas.remove(); this.toolbar.remove(); }

    get drawings() { return DS.list(this.w.symbol); }

    /* ---------- coordinate transforms ---------- */
    get ts() { return this.w.chart.timeScale(); }
    timeToLogical(t) {
      const b = this.w.bars, n = b.length; if (!n) return null;
      const step = this.w.iv.sec;
      if (t <= b[0].time) return (t - b[0].time) / step;
      if (t >= b[n - 1].time) return n - 1 + (t - b[n - 1].time) / step;
      const i = W.bsearch(b, t); if (i >= 0) return i;
      const hi = -i - 1, lo = hi - 1;
      return lo + (t - b[lo].time) / (b[hi].time - b[lo].time);
    }
    logicalToTime(l) {
      const b = this.w.bars, n = b.length; if (!n) return null;
      const i = Math.round(l), step = this.w.iv.sec;
      if (i < 0) return b[0].time + i * step;
      if (i >= n) return b[n - 1].time + (i - n + 1) * step;
      return b[i].time;
    }
    tx(t) { const l = this.timeToLogical(t); return l == null ? null : this.ts.logicalToCoordinate(l); }
    py(p) { return this.w.mainSeries.priceToCoordinate(p); }
    xt(x) { const l = this.ts.coordinateToLogical(x); return l == null ? null : this.logicalToTime(l); }
    yp(y) { return this.w.mainSeries.coordinateToPrice(y); }
    pane() { const s = this.w.chart.paneSize(0); return { w: this.ts.width(), h: s.height }; }

    /** pointer → {t, p} with optional magnet snap to OHLC */
    pointAt(x, y) {
      let t = this.xt(x), p = this.yp(y);
      if (t == null || p == null) return null;
      if (!!W.settings.magnet !== !!W.snapHeld) { // Ctrl/⌘ held inverts magnet
        const i = W.bsearch(this.w.bars, t);
        if (i >= 0) {
          const b = this.w.bars[i];
          let best = p, bd = Infinity;
          for (const v of [b.open, b.high, b.low, b.close]) { const d = Math.abs(this.py(v) - y); if (d < bd) { bd = d; best = v; } }
          p = best; // strong magnet: always lands exactly on open/high/low/close
        }
      }
      return { t, p };
    }

    /* ---------- input ---------- */
    _local(e) { const r = this.host.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    _bind() {
      this.ac = new AbortController();
      const o = { signal: this.ac.signal };
      const oc = { signal: this.ac.signal, capture: true };
      const stopIfBlocked = (e) => { if (this.block) { e.stopPropagation(); e.preventDefault?.(); } };
      this.host.addEventListener('mousedown', stopIfBlocked, oc);
      this.host.addEventListener('touchstart', stopIfBlocked, { ...oc, passive: false });
      this.host.addEventListener('pointerdown', (e) => this._down(e), oc);
      this.host.addEventListener('pointermove', (e) => this._move(e), o);
      window.addEventListener('pointermove', (e) => this._dragMove(e), o);
      window.addEventListener('pointerup', (e) => this._up(e), o);
      this.host.addEventListener('dblclick', (e) => {
        const { x, y } = this._local(e); const hit = this.hitTest(x, y);
        if (hit && hit.d.type === 'text') { e.stopPropagation(); this.editText(hit.d); }
      }, oc);
    }
    _inPane(x, y) { const { w, h } = this.pane(); return x >= 0 && x <= w && y >= 0 && y <= h; }
    _down(e) {
      this.block = false;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const { x, y } = this._local(e);
      if (!this._inPane(x, y)) return;
      if (this.w.replayPicking) { this.block = true; e.stopPropagation(); this.w.pickReplayAt(x); return; }
      if (this.tool !== 'cursor') {
        this.block = true; e.stopPropagation(); e.preventDefault();
        const pt = this.pointAt(x, y); if (!pt) return;
        if (!this.creating) {
          const spec = TOOLS[this.tool];
          const d = { id: W.uid(), type: this.tool, pts: [pt], color: this._defaultColor(this.tool), width: 2 };
          if (this.tool === 'long' || this.tool === 'short') this._initPosition(d, pt);
          if (spec.n === 1) { this._commit(d); if (d.type === 'text') this.editText(d, true); return; }
          d.pts.push({ ...pt });
          this.creating = { d, downX: x, downY: y };
        } else {
          const d = this.creating.d;
          if (d.pts.length >= TOOLS[d.type].n) this._commit(d); else d.pts.push({ ...pt });
        }
        return;
      }
      const hit = this.hitTest(x, y);
      if (hit && !hit.d.locked) {
        this.block = true; e.stopPropagation(); e.preventDefault();
        this.select(hit.d);
        DS.snapshot(this.w.symbol);
        this.drag = { d: hit.d, handle: hit.handle, start: this.pointAt(x, y) || { t: 0, p: 0 }, sx: x, sy: y,
          orig: JSON.parse(JSON.stringify(hit.d.pts)), startL: this.ts.coordinateToLogical(x), startP: this.yp(y) };
        try { this.host.setPointerCapture(e.pointerId); } catch { /* */ }
      } else if (hit && hit.d.locked) {
        this.select(hit.d);
      } else if (this.selected) {
        this.select(null);
      }
    }
    _move(e) {
      const { x, y } = this._local(e);
      const snap = e.ctrlKey || e.metaKey;
      if (snap !== !!W.snapHeld) W.app.setSnap(snap);
      if (this.creating) {
        const pt = this.pointAt(x, y);
        if (pt) {
          const d = this.creating.d;
          // Shift locks lines horizontal while drawing
          if (e.shiftKey && ['trend', 'ray', 'extended', 'arrow', 'channel'].includes(d.type) && d.pts.length === 2) pt.p = d.pts[0].p;
          d.pts[d.pts.length - 1] = pt; this.sig = '';
        }
        return;
      }
      if (this.drag) return;
      const hit = this.tool === 'cursor' && this._inPane(x, y) ? this.hitTest(x, y) : null;
      const key = hit ? hit.d.id + ':' + hit.handle : null;
      if (key !== this.hoverKey) { this.hoverKey = key; this.hover = hit; this.sig = ''; }
      this.host.style.cursor = this.tool !== 'cursor' || this.w.replayPicking ? 'crosshair' : hit ? (hit.handle >= 0 ? 'grab' : 'move') : '';
    }
    _dragMove(e) {
      if (!this.drag) return;
      const { x, y } = this._local(e);
      const g = this.drag, d = g.d;
      const pt = this.pointAt(x, y); if (!pt) return;
      if (g.handle >= 0) {
        if (d.type === 'long' || d.type === 'short') this._dragPositionHandle(d, g.handle, pt);
        else d.pts[g.handle] = d.type === 'hline' || d.type === 'hray' ? { t: d.pts[0].t, p: pt.p } : d.type === 'vline' ? { t: pt.t, p: d.pts[0].p } : pt;
      } else {
        const l = this.ts.coordinateToLogical(x), p = this.yp(y);
        if (l == null || p == null) return;
        const dl = Math.round(l - g.startL), dp = p - g.startP;
        d.pts = g.orig.map((o) => ({ t: d.type === 'hline' ? o.t : this.logicalToTime(this.timeToLogical(o.t) + dl), p: d.type === 'vline' ? o.p : o.p + dp }));
      }
      this.sig = '';
    }
    _up(e) {
      if (this.creating && TOOLS[this.creating.d.type].n === 2) {
        const { x, y } = this._local(e);
        if (Math.hypot(x - this.creating.downX, y - this.creating.downY) > 6) this._commit(this.creating.d); // drag-to-draw
      }
      if (this.drag) { this.drag = null; DS.changed(); }
      this.block = false;
    }
    _commit(d) {
      DS.snapshot(this.w.symbol);
      if (!this.drawings.includes(d)) this.drawings.push(d);
      this.creating = null;
      this.select(d);
      DS.changed();
      if (!W.settings.stayInDrawing) W.app.setTool('cursor');
    }
    cancel() { if (this.creating) { this.creating = null; this.sig = ''; } }
    _defaultColor(type) { return type === 'measure' ? '#5b9cff' : type === 'text' ? '#e6e9ef' : W.settings.drawColor || '#5b9cff'; }

    /* ---------- long / short position ---------- */
    _initPosition(d, pt) {
      const sign = d.type === 'long' ? 1 : -1;
      const vis = this.ts.getVisibleLogicalRange();
      const span = vis ? Math.max(8, Math.round((vis.to - vis.from) / 6)) : 20;
      const end = this.logicalToTime(this.timeToLogical(pt.t) + span);
      const rng = this._visiblePriceRange() * 0.06 || pt.p * 0.02;
      d.pts = [pt, { t: end, p: pt.p + sign * rng * 2 }, { t: end, p: pt.p - sign * rng }];
    }
    _visiblePriceRange() { const { h } = this.pane(); const a = this.yp(0), b = this.yp(h); return a != null && b != null ? Math.abs(a - b) : 0; }
    _dragPositionHandle(d, h, pt) {
      if (h === 0) { const dp = pt.p - d.pts[0].p; d.pts[0] = { t: pt.t, p: pt.p }; d.pts[1].p += dp; d.pts[2].p += dp; }
      else if (h === 1) d.pts[1].p = pt.p;
      else if (h === 2) d.pts[2].p = pt.p;
      else if (h === 3) { d.pts[1].t = pt.t; d.pts[2].t = pt.t; }
    }

    /* ---------- selection & mini toolbar ---------- */
    select(d) {
      this.selected = d; this.sig = '';
      this.toolbar.classList.toggle('show', !!d);
      if (d) {
        W.$$('.sw', this.toolbar).forEach((s) => s.classList.toggle('on', s.dataset.c === d.color));
        W.$('.lock', this.toolbar).classList.toggle('on', !!d.locked);
        W.$('.wsel', this.toolbar).value = d.width || 2;
        W.$('.dalert', this.toolbar).style.display = W.alertableDrawing(d) ? '' : 'none';
      }
    }
    _buildToolbar() {
      const tb = this.toolbar = W.el('div', { class: 'draw-tb' });
      for (const c of SWATCHES) tb.append(W.el('button', { class: 'sw', 'data-c': c, style: { background: c }, title: c, onclick: () => this._style({ color: c }) }));
      const wsel = W.el('select', { class: 'wsel', title: 'Line width', onchange: (e) => this._style({ width: +e.target.value }) },
        ...[1, 2, 3, 4].map((v) => W.el('option', { value: v }, v + 'px')));
      tb.append(wsel,
        W.el('button', { class: 'lock', title: 'Lock', html: W.icon('lock'), onclick: () => this._style({ locked: !this.selected?.locked }) }),
        W.el('button', { class: 'dalert', title: 'Alert when price crosses this line', html: W.icon('bell'), onclick: () => this.selected && W.app.drawingAlert(this.w, this.selected) }),
        W.el('button', { title: 'Clone', html: W.icon('copy'), onclick: () => this._clone() }),
        W.el('button', { title: 'Delete (Del)', html: W.icon('trash'), onclick: () => this.deleteSelected() }));
      this.w.cell.append(tb);
    }
    _style(patch) {
      const d = this.selected; if (!d) return;
      DS.snapshot(this.w.symbol); Object.assign(d, patch); DS.changed(); this.select(d);
      if (patch.color) W.settings.drawColor = patch.color, W.saveSettings();
    }
    _clone() {
      const d = this.selected; if (!d) return;
      const c = JSON.parse(JSON.stringify(d)); c.id = W.uid(); c.locked = false;
      c.pts = c.pts.map((p) => ({ t: this.logicalToTime(this.timeToLogical(p.t) + 5), p: p.p }));
      DS.snapshot(this.w.symbol); this.drawings.push(c); DS.changed(); this.select(c);
    }
    deleteSelected() {
      const d = this.selected; if (!d) return false;
      DS.snapshot(this.w.symbol);
      const arr = this.drawings; const i = arr.indexOf(d); if (i >= 0) arr.splice(i, 1);
      this.select(null); DS.changed(); return true;
    }
    editText(d, isNew) {
      const x = this.tx(d.pts[0].t), y = this.py(d.pts[0].p);
      const inp = W.el('input', { class: 'text-edit', value: d.text || '', placeholder: 'Type a note…', style: { left: (x ?? 40) + 'px', top: ((y ?? 40) - 14) + 'px' } });
      this.host.append(inp); inp.focus(); inp.select();
      const done = (save) => {
        if (inp.dataset.done) return;
        inp.dataset.done = '1'; inp.remove();
        if (save && inp.value.trim()) { d.text = inp.value.trim(); DS.changed(); }
        else if (isNew && !d.text) { const arr = this.drawings; arr.splice(arr.indexOf(d), 1); this.select(null); DS.changed(); }
      };
      inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
      inp.addEventListener('blur', () => done(true));
    }

    /* ---------- hit testing ---------- */
    handles(d) {
      const P = d.pts.map((p) => ({ x: this.tx(p.t), y: this.py(p.p) }));
      const { w, h } = this.pane();
      switch (d.type) {
        case 'hline': return [{ x: w / 2, y: P[0].y }];
        case 'hray': return [P[0]];
        case 'vline': return [{ x: P[0].x, y: h / 2 }];
        case 'long': case 'short': return [P[0], { x: P[0].x, y: P[1].y }, { x: P[0].x, y: P[2].y }, { x: P[1].x, y: P[0].y }];
        case 'text': return [];
        case 'frvp': return [{ x: P[0].x, y: h - 14 }, { x: P[1].x, y: h - 14 }];
        default: return P;
      }
    }
    hitTest(x, y) {
      if (W.settings.hideDrawings) return null;
      const list = this.drawings;
      const sel = this.selected && list.includes(this.selected) ? this.selected : null;
      if (sel) {
        const hs = this.handles(sel);
        for (let i = 0; i < hs.length; i++) if (hs[i].x != null && hs[i].y != null && Math.hypot(hs[i].x - x, hs[i].y - y) < 8) return { d: sel, handle: i };
      }
      for (let i = list.length - 1; i >= 0; i--) { const d = list[i]; if (this._hitBody(d, x, y)) return { d, handle: -1 }; }
      return null;
    }
    _hitBody(d, x, y) {
      const P = d.pts.map((p) => ({ x: this.tx(p.t), y: this.py(p.p) }));
      if (P.some((p) => p.x == null || p.y == null)) return false;
      const { w, h } = this.pane(); const T = 6;
      switch (d.type) {
        case 'trend': case 'arrow': case 'measure-line': return distSeg(x, y, P[0].x, P[0].y, P[1].x, P[1].y) < T;
        case 'ray': { const e = extend(P[0].x, P[0].y, P[1].x, P[1].y, w, h, 'ray'); return distSeg(x, y, ...e) < T; }
        case 'extended': { const e = extend(P[0].x, P[0].y, P[1].x, P[1].y, w, h, 'both'); return distSeg(x, y, ...e) < T; }
        case 'hline': return Math.abs(y - P[0].y) < T;
        case 'hray': return Math.abs(y - P[0].y) < T && x >= P[0].x - T;
        case 'vline': return Math.abs(x - P[0].x) < T;
        case 'channel': { const [a, b] = this._channelLines(d); return (a && distSeg(x, y, ...a) < T) || (b && distSeg(x, y, ...b) < T); }
        case 'rect': case 'measure': case 'fib': {
          const x1 = Math.min(P[0].x, P[1].x), x2 = Math.max(P[0].x, P[1].x), y1 = Math.min(P[0].y, P[1].y), y2 = Math.max(P[0].y, P[1].y);
          if (d.type === 'fib') return x >= x1 - T && x <= Math.max(x2, w) && y >= y1 - T && y <= y2 + T;
          return x >= x1 - T && x <= x2 + T && y >= y1 - T && y <= y2 + T;
        }
        case 'long': case 'short': {
          const x1 = P[0].x, x2 = P[1].x, ys = [P[1].y, P[2].y];
          return x >= Math.min(x1, x2) && x <= Math.max(x1, x2) && y >= Math.min(...ys) && y <= Math.max(...ys);
        }
        case 'text': { const bw = this._textW(d) + 12; return x >= P[0].x - 4 && x <= P[0].x + bw && y >= P[0].y - 14 && y <= P[0].y + 8; }
        case 'frvp': { const x1 = Math.min(P[0].x, P[1].x), x2 = Math.max(P[0].x, P[1].x); return x >= x1 - T && x <= x2 + T && y >= 0 && y <= h; }
        case 'avwap': { const pts = this._avwap(d); if (!pts) return false; const l = this.ts.coordinateToLogical(x); if (l == null) return false; const k = Math.round(l) - pts.from; if (k < 0 || k >= pts.v.length) return false; const yy = this.py(pts.v[k]); return yy != null && Math.abs(yy - y) < T + 2; }
      }
      return false;
    }
    _avwap(d) {
      const b = this.w.bars; if (!b.length) return null;
      let i = W.bsearch(b, d.pts[0].t); if (i < 0) i = -i - 1; if (i >= b.length) return null;
      const v = []; let pv = 0, vol = 0;
      for (let k = i; k < b.length; k++) { const tp = (b[k].high + b[k].low + b[k].close) / 3, vv = b[k].volume || 1; pv += tp * vv; vol += vv; v.push(pv / vol); }
      return { from: i, v };
    }
    _textW(d) { this.ctx.font = '13px ' + W.FONT; return this.ctx.measureText(d.text || '').width; }
    _channelLines(d) {
      const [a, b, c] = d.pts;
      if (!c) return [null, null];
      const la = this.timeToLogical(a.t), lb = this.timeToLogical(b.t), lc = this.timeToLogical(c.t);
      const slope = lb === la ? 0 : (b.p - a.p) / (lb - la);
      const off = c.p - (a.p + slope * (lc - la));
      const L = (p1, p2) => { const x1 = this.tx(p1.t), y1 = this.py(p1.p), x2 = this.tx(p2.t), y2 = this.py(p2.p); return x1 == null || y1 == null || x2 == null || y2 == null ? null : [x1, y1, x2, y2]; };
      return [L(a, b), L({ t: a.t, p: a.p + off }, { t: b.t, p: b.p + off })];
    }

    /* ---------- render loop: redraw only when the view actually changed ---------- */
    _loop() {
      this.raf = requestAnimationFrame(this._loop);
      const w = this.w; if (!w.mainSeries || !w.bars.length) return;
      const r = this.ts.getVisibleLogicalRange();
      const sz = this.host.clientWidth + 'x' + this.host.clientHeight;
      const ref = w.bars[w.bars.length - 1].close;
      const sig = [sz, r && r.from.toFixed(3), r && r.to.toFixed(3), this.py(ref)?.toFixed(2), this.py(ref * 1.01)?.toFixed(2), DS.version, w.dataVersion,
        Math.floor(Date.now() / 1000), this.selected?.id, W.settings.hideDrawings, w.paneSig()].join('|');
      if (sig === this.sig) return;
      this.sig = sig;
      this.render();
    }
    render(targetCtx, scale) {
      const dpr = scale || window.devicePixelRatio || 1;
      const cw = this.host.clientWidth, ch = this.host.clientHeight;
      let ctx = targetCtx;
      if (!ctx) {
        if (this.canvas.width !== Math.round(cw * dpr) || this.canvas.height !== Math.round(ch * dpr)) {
          this.canvas.width = Math.round(cw * dpr); this.canvas.height = Math.round(ch * dpr);
          this.canvas.style.width = cw + 'px'; this.canvas.style.height = ch + 'px';
        }
        ctx = this.ctx;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, cw, ch);
      } else ctx.save(), ctx.scale(dpr, dpr);
      const { w, h } = this.pane();
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
      this.w.renderCustom(ctx, { w, h, ov: this });
      if (!W.settings.hideDrawings) {
        for (const d of this.drawings) this._draw(ctx, d, w, h);
        if (this.creating) this._draw(ctx, this.creating.d, w, h);
      }
      ctx.restore();
      this._countdown(ctx, w);
      if (targetCtx) ctx.restore();
    }

    _countdown(ctx, paneW) {
      const wd = this.w;
      if (!W.settings.countdown || wd.replay || !wd.bars.length || wd.isTradfi) return;
      const last = wd.bars[wd.bars.length - 1];
      const closeAt = W.barClose(last.time, wd.iv), left = closeAt - Date.now() / 1000;
      if (left <= 0 || left > 40 * 86400) return;
      const y = this.py(last.close); if (y == null) return;
      const psw = wd.chart.priceScale('right').width();
      const up = last.close >= last.open;
      ctx.font = '11px ' + W.FONT_MONO;
      ctx.fillStyle = up ? W.cssVar('--up') : W.cssVar('--down');
      ctx.globalAlpha = 0.85;
      ctx.fillRect(paneW, y + 10, psw, 16);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      ctx.fillText(W.fmtDuration(left), paneW + 6, y + 18.5);
    }

    _draw(ctx, d, w, h) {
      const P = d.pts.map((p) => ({ x: this.tx(p.t), y: this.py(p.p) }));
      if (P.some((p) => p.x == null || p.y == null)) return;
      const sel = this.selected === d || (this.hover && this.hover.d === d);
      ctx.strokeStyle = d.color; ctx.fillStyle = d.color; ctx.lineWidth = d.width || 2; ctx.setLineDash([]);
      ctx.font = '11px ' + W.FONT; ctx.textBaseline = 'middle';
      const line = (x1, y1, x2, y2) => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
      const dec = this.w.decimals;
      const label = (txt, x, y, bg, align = 'left') => {
        ctx.font = '11px ' + W.FONT; const tw = ctx.measureText(txt).width;
        const bx = align === 'right' ? x - tw - 10 : align === 'center' ? x - tw / 2 - 5 : x;
        ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(bx, y - 9, tw + 10, 18, 4); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.fillText(txt, bx + 5, y + 0.5);
      };
      switch (d.type) {
        case 'trend': line(P[0].x, P[0].y, P[1].x, P[1].y); break;
        case 'arrow': {
          line(P[0].x, P[0].y, P[1].x, P[1].y);
          const a = Math.atan2(P[1].y - P[0].y, P[1].x - P[0].x), L = 12;
          ctx.beginPath(); ctx.moveTo(P[1].x, P[1].y);
          ctx.lineTo(P[1].x - L * Math.cos(a - 0.45), P[1].y - L * Math.sin(a - 0.45));
          ctx.lineTo(P[1].x - L * Math.cos(a + 0.45), P[1].y - L * Math.sin(a + 0.45)); ctx.closePath(); ctx.fill();
          break;
        }
        case 'ray': line(...extend(P[0].x, P[0].y, P[1].x, P[1].y, w, h, 'ray')); break;
        case 'extended': line(...extend(P[0].x, P[0].y, P[1].x, P[1].y, w, h, 'both')); break;
        case 'hline': line(0, P[0].y, w, P[0].y); label(W.fmtPrice(d.pts[0].p, dec), w - 4, P[0].y, d.color, 'right'); break;
        case 'hray': line(P[0].x, P[0].y, w, P[0].y); label(W.fmtPrice(d.pts[0].p, dec), w - 4, P[0].y, d.color, 'right'); break;
        case 'vline': line(P[0].x, 0, P[0].x, h); break;
        case 'channel': {
          const [a, b] = this._channelLines(d);
          if (a) line(...a);
          if (b) {
            line(...b);
            ctx.globalAlpha = 0.08; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(a[2], a[3]); ctx.lineTo(b[2], b[3]); ctx.lineTo(b[0], b[1]); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
            ctx.setLineDash([4, 4]); ctx.lineWidth = 1; line((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, (a[3] + b[3]) / 2); ctx.setLineDash([]);
          }
          break;
        }
        case 'rect': {
          const x = Math.min(P[0].x, P[1].x), y = Math.min(P[0].y, P[1].y), rw = Math.abs(P[1].x - P[0].x), rh = Math.abs(P[1].y - P[0].y);
          ctx.globalAlpha = 0.12; ctx.fillRect(x, y, rw, rh); ctx.globalAlpha = 1; ctx.strokeRect(x, y, rw, rh); break;
        }
        case 'fib': {
          const [a, b] = d.pts; const x1 = Math.min(P[0].x, P[1].x);
          ctx.lineWidth = 1;
          FIB.forEach((lv, i) => {
            const price = b.p - (b.p - a.p) * lv, y = this.py(price); if (y == null) return;
            ctx.strokeStyle = FIB_COLORS[i]; line(x1, y, w, y);
            if (i < FIB.length - 1) { const y2 = this.py(b.p - (b.p - a.p) * FIB[i + 1]); if (y2 != null) { ctx.fillStyle = FIB_COLORS[i]; ctx.globalAlpha = 0.06; ctx.fillRect(x1, y, w - x1, y2 - y); ctx.globalAlpha = 1; } }
            ctx.fillStyle = FIB_COLORS[i]; ctx.textAlign = 'left'; ctx.fillText(`${lv} (${W.fmtPrice(price, dec)})`, x1 + 4, y - 7);
          });
          ctx.strokeStyle = d.color; ctx.setLineDash([3, 3]); line(P[0].x, P[0].y, P[1].x, P[1].y); ctx.setLineDash([]);
          break;
        }
        case 'measure': {
          const [a, b] = d.pts; const up = b.p >= a.p;
          const col = up ? '#5b9cff' : '#ff5c7a';
          const x = Math.min(P[0].x, P[1].x), y = Math.min(P[0].y, P[1].y), rw = Math.abs(P[1].x - P[0].x), rh = Math.abs(P[1].y - P[0].y);
          ctx.fillStyle = col; ctx.globalAlpha = 0.15; ctx.fillRect(x, y, rw, rh); ctx.globalAlpha = 1;
          ctx.strokeStyle = col; ctx.lineWidth = 1;
          line(x + rw / 2, P[0].y, x + rw / 2, P[1].y); line(P[0].x, y + rh / 2, P[1].x, y + rh / 2);
          const bars = Math.round(this.timeToLogical(b.t) - this.timeToLogical(a.t));
          const dp = b.p - a.p;
          label(`${dp >= 0 ? '+' : ''}${W.fmtPrice(dp, dec)}  (${W.fmtPct((dp / a.p) * 100)})`, x + rw / 2, up ? y - 26 : y + rh + 12, col, 'center');
          label(`${bars} bars · ${W.fmtDuration(Math.abs(b.t - a.t))}`, x + rw / 2, up ? y - 8 : y + rh + 30, col, 'center');
          break;
        }
        case 'long': case 'short': {
          const [e, tg, st] = d.pts;
          const x1 = Math.min(P[0].x, P[1].x), x2 = Math.max(P[0].x, P[1].x), rw = x2 - x1;
          ctx.fillStyle = '#3ccf91'; ctx.globalAlpha = 0.18; ctx.fillRect(x1, Math.min(P[0].y, P[1].y), rw, Math.abs(P[1].y - P[0].y));
          ctx.fillStyle = '#ff5c7a'; ctx.fillRect(x1, Math.min(P[0].y, P[2].y), rw, Math.abs(P[2].y - P[0].y)); ctx.globalAlpha = 1;
          ctx.strokeStyle = '#8a93a6'; ctx.lineWidth = 1; line(x1, P[0].y, x2, P[0].y);
          const rew = Math.abs(tg.p - e.p), risk = Math.abs(e.p - st.p), rr = risk ? rew / risk : 0;
          const lastClose = this.w.bars[this.w.bars.length - 1]?.close;
          const pnl = lastClose ? ((lastClose - e.p) / e.p) * 100 * (d.type === 'long' ? 1 : -1) : 0;
          label(`Target ${W.fmtPrice(tg.p, dec)}  ${W.fmtPct(((tg.p - e.p) / e.p) * 100)}`, x1 + rw / 2, P[1].y + (P[1].y < P[0].y ? -12 : 12), '#2aa876', 'center');
          label(`Stop ${W.fmtPrice(st.p, dec)}  ${W.fmtPct(((st.p - e.p) / e.p) * 100)}`, x1 + rw / 2, P[2].y + (P[2].y > P[0].y ? 12 : -12), '#d94862', 'center');
          label(`${d.type === 'long' ? 'Long' : 'Short'} · R:R ${rr.toFixed(2)} · open P&L ${W.fmtPct(pnl)}`, x1 + rw / 2, P[0].y, '#3a4152', 'center');
          break;
        }
        case 'frvp': {
          const b = this.w.bars; if (!b.length) break;
          let i0 = Math.round(this.timeToLogical(Math.min(d.pts[0].t, d.pts[1].t))), i1 = Math.round(this.timeToLogical(Math.max(d.pts[0].t, d.pts[1].t)));
          i0 = W.clamp(i0, 0, b.length - 1); i1 = W.clamp(i1, 0, b.length - 1);
          const x1 = Math.min(P[0].x, P[1].x), x2 = Math.max(P[0].x, P[1].x);
          ctx.fillStyle = d.color; ctx.globalAlpha = 0.05; ctx.fillRect(x1, 0, x2 - x1, h); ctx.globalAlpha = 1;
          ctx.strokeStyle = d.color; ctx.lineWidth = 1; ctx.setLineDash([2, 3]); line(x1, 0, x1, h); line(x2, 0, x2, h); ctx.setLineDash([]);
          W.drawProfile(ctx, this, b, i0, i1, { rows: d.rows || 30, va: 70, width: 100 }, null, Math.max(20, x2 - x1), x1);
          break;
        }
        case 'avwap': {
          const pts = this._avwap(d); if (!pts) break;
          ctx.beginPath(); let started = false;
          for (let k = 0; k < pts.v.length; k++) {
            const x = this.ts.logicalToCoordinate(pts.from + k), y = this.py(pts.v[k]);
            if (x == null || y == null) continue;
            if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
          }
          ctx.stroke();
          ctx.beginPath(); ctx.arc(P[0].x, this.py(pts.v[0]) ?? P[0].y, 3.5, 0, Math.PI * 2); ctx.fill();
          label('AVWAP ' + W.fmtPrice(pts.v[pts.v.length - 1], dec), this.ts.logicalToCoordinate(pts.from + pts.v.length - 1) + 6, this.py(pts.v[pts.v.length - 1]), d.color);
          break;
        }
        case 'text': {
          ctx.font = '13px ' + W.FONT; const tw = ctx.measureText(d.text || '…').width;
          ctx.fillStyle = 'rgba(20,24,32,.82)'; ctx.beginPath(); ctx.roundRect(P[0].x - 4, P[0].y - 14, tw + 12, 22, 5); ctx.fill();
          ctx.strokeStyle = d.color; ctx.lineWidth = 1; ctx.stroke();
          ctx.fillStyle = d.color; ctx.textAlign = 'left'; ctx.fillText(d.text || '…', P[0].x + 2, P[0].y - 2.5);
          break;
        }
      }
      if (sel && !d.locked) {
        for (const p of this.handles(d)) {
          if (p.x == null || p.y == null) continue;
          ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = W.cssVar('--bg'); ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = d.color; ctx.stroke();
        }
      }
    }
  }

  W.Overlay = Overlay;
})();
