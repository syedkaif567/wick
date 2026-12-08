/* Wick — app shell: layout, toolbars, dialogs, search, keyboard */
'use strict';

(() => {
  const { $, $$, el } = W;

  /* ---------- settings ---------- */
  W.settings = Object.assign({ theme: 'dark', tz: '', magnet: false, stayInDrawing: false, hideDrawings: false, countdown: true, grid: true,
    magnetCrosshair: false, drawColor: '#5b9cff', favIntervals: ['1m', '5m', '15m', '1h', '4h', '1d', '1w'],
    sessionBreaks: false, liqBubbles: true,
    sync: { symbol: false, interval: false, crosshair: true, time: false } }, W.store.get('settings', {}));
  W.saveSettings = () => W.store.set('settings', W.settings);

  const LAYOUTS = { '1': 1, '2v': 2, '2h': 2, '3': 3, '3r': 3, '4': 4, '6': 6, '8': 8, '9': 9, '16': 16 };
  const LAYOUT_LABEL = { '1': 'Single', '2v': '2 side by side', '2h': '2 stacked', '3': '3 (1 big + 2)', '3r': '3 columns', '4': '2 × 2', '6': '3 × 2', '8': '4 × 2', '9': '3 × 3', '16': '4 × 4' };
  const DEFAULT_SYMS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'LINKUSDT', 'AVAXUSDT', 'SUIUSDT', 'ADAUSDT', 'TRXUSDT', 'LTCUSDT', 'DOTUSDT', 'NEARUSDT', 'APTUSDT', 'ARBUSDT'];

  const app = W.app = {
    charts: [], active: null, tool: 'cursor',
    state: W.store.get('layout', { layout: '1', charts: [{ symbol: 'BTCUSDT', interval: '1h', type: 'candles', indicators: [{ id: 'vol' }, { id: 'ema', params: { length: 21 } }] }], active: 0 }),

    /* ---------- boot ---------- */
    async boot() {
      document.documentElement.dataset.theme = W.settings.theme;
      this.buildTopbar(); this.buildToolbar(); W.panels.init();
      this.bindKeys();
      W.bus.on('ws-status', (s) => { const d = $('#ws'); d.className = 'ws ' + s; d.title = 'Live feed: ' + s; });
      W.bus.on('layout-changed', W.debounce(() => this.save(), 300));
      W.bus.on('crosshair', (e) => this.syncCrosshair(e));
      W.bus.on('time-range', (e) => this.syncTime(e));
      W.bus.on('drawings-changed', () => this.charts.forEach((c) => { c.overlay.sig = ''; }));
      try { await W.data.loadSymbols(); W.panels.refreshWatch(); } catch (e) { W.toast('Could not load the symbol list — is Binance reachable from your network?', 'err', 9000); }
      this.applyLayout(this.state.layout);
      this.view = 'chart'; document.body.dataset.view = 'chart';
      W.data.loadTickers().then(() => W.panels.refreshWatch()).catch(() => {});
      setInterval(() => this.updateTitle(), 1000);
    },
    save() {
      this.state.charts = this.charts.map((c) => c.config());
      this.state.active = this.charts.indexOf(this.active);
      W.store.set('layout', this.state);
    },

    /* ---------- layout grid ---------- */
    applyLayout(id) {
      const n = LAYOUTS[id] || 1;
      const prev = this.charts.map((c) => c.config());
      const saved = this.state.charts || [];
      this.charts.forEach((c) => c.destroy());
      this.charts = [];
      const grid = $('#grid');
      grid.className = 'grid L' + id; grid.innerHTML = '';
      const used = new Set();
      for (let i = 0; i < n; i++) {
        const tpl = prev[0] || saved[0] || {};
        const cfg = prev[i] || saved[i] || { interval: tpl.interval, type: tpl.type, indicators: [{ id: 'vol' }], symbol: DEFAULT_SYMS.find((s) => !used.has(s)) || 'BTCUSDT' };
        used.add(cfg.symbol);
        if (W.settings.sync.interval && prev[0]) cfg.interval = prev[0].interval;
        const cell = el('div', { class: 'cell' });
        grid.append(cell);
        const w = new W.ChartWidget(cell, cfg, i);
        cell.addEventListener('pointerdown', () => this.setActive(w), true);
        this.charts.push(w);
      }
      this.state.layout = id;
      this.setActive(this.charts[W.clamp(this.state.active || 0, 0, n - 1)]);
      $('#layoutBtn').innerHTML = W.icon('layout') + `<span>${id === '1' ? '' : n}</span>`;
      this.save();
    },
    setActive(w) {
      if (!w || this.active === w) return;
      this.active = w;
      this.charts.forEach((c) => c.cell.classList.toggle('active', c === w && this.charts.length > 1));
      this.syncToolbar();
      W.bus.emit('active-changed', w);
      this.save();
    },
    syncToolbar() {
      const w = this.active; if (!w) return;
      const meta = W.data.symbol(w.symbol);
      $('#symBtn span').textContent = w.symbolName(); void meta;
      $$('#ivFav button').forEach((b) => b.classList.toggle('on', b.dataset.iv === w.interval));
      $('#ivMore span').textContent = W.settings.favIntervals.includes(w.interval) ? '' : W.intervalLabel(w.interval);
      $('#typeBtn').title = 'Chart type: ' + W.CHART_TYPES[w.type];
      this.updateTitle();
    },
    updateTitle() {
      const w = this.active; if (!w || !w.bars.length) return;
      const meta = W.data.symbol(w.symbol);
      const last = w.bars[w.bars.length - 1];
      document.title = `${meta ? meta.b : w.symbolName()} ${w.fmtAxis(last.close)} · Wick`;
    },
    loadSymbol(sym) {
      const targets = W.settings.sync.symbol ? this.charts : [this.active];
      targets.forEach((c) => c.setSymbol(sym));
      this.syncToolbar(); W.bus.emit('active-changed', this.active);
    },
    setInterval(code) {
      const targets = W.settings.sync.interval ? this.charts : [this.active];
      let ok = true; targets.forEach((c) => { ok = c.setInterval(code) && ok; });
      this.syncToolbar(); return ok;
    },
    syncTime({ w, r }) {
      if (!W.settings.sync.time || this.charts.length < 2 || this._syncingT || !r || w !== this.active) return;
      this._syncingT = true;
      for (const c of this.charts) if (c !== w && c.bars.length) { try { c.chart.timeScale().setVisibleRange(r); } catch { /* */ } }
      this._syncingT = false;
    },
    setView(v) {
      if (this.view === v) return;
      const prev = this.view; this.view = v;
      document.body.dataset.view = v;
      $$('#viewTabs button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
      if (prev === 'liq') W.liqmap.hide(); if (prev === 'market') W.market.hide();
      if (v === 'liq') { W.liqmap.show(this.active && !this.active.synthetic && !this.active.isTradfi ? this.active.symbol : null, this._liqForce); this._liqForce = false; }
      if (v === 'market') W.market.show();
      if (v === 'chart') this.charts.forEach((c) => { c.overlay.sig = ''; });
    },
    syncCrosshair({ w, p }) {
      if (!W.settings.sync.crosshair || this.charts.length < 2 || this._syncing) return;
      this._syncing = true;
      for (const c of this.charts) {
        if (c === w || !c.mainSeries) continue;
        if (!p || p.time == null) { c.chart.clearCrosshairPosition(); continue; }
        // align by time; snap to the bar containing that moment on the other chart's interval
        const t = W.bucketStart(p.time, c.iv);
        const i = W.bsearch(c.bars, t);
        if (i >= 0) c.chart.setCrosshairPosition(c.bars[i].close, c.bars[i].time, c.mainSeries); else c.chart.clearCrosshairPosition();
      }
      this._syncing = false;
    },

    /* ---------- top bar ---------- */
    buildTopbar() {
      const top = $('#top');
      const symBtn = el('button', { id: 'symBtn', class: 'tb sym', title: 'Symbol search (just start typing)', onclick: () => this.openSearch() }, el('i', { html: W.icon('search') }), el('span', {}, '—'));
      const fav = el('div', { id: 'ivFav', class: 'seg' });
      const renderFav = () => {
        fav.innerHTML = '';
        for (const iv of W.settings.favIntervals) fav.append(el('button', { 'data-iv': iv, onclick: () => this.setInterval(iv) }, W.intervalLabel(iv)));
        this.syncToolbar();
      };
      this.renderFav = renderFav;
      const more = el('button', { id: 'ivMore', class: 'tb', title: 'All intervals + custom', onclick: (e) => this.intervalMenu(e.currentTarget) }, el('span'), el('i', { html: W.icon('chevron') }));
      const typeBtn = el('button', { id: 'typeBtn', class: 'tb', html: W.icon('candles'), onclick: (e) => this.typeMenu(e.currentTarget) });
      const btn = (id, icon, label, fn, title) => el('button', { id, class: 'tb', title: title || label, onclick: fn }, el('i', { html: W.icon(icon) }), label ? el('span', { class: 'lbl' }, label) : null);
      top.append(
        el('div', { class: 'brand', title: 'Wick' }, el('b', {}, 'wick')),
        el('div', { id: 'viewTabs', class: 'seg views' }, ...[['chart', 'chart', 'Chart'], ['liq', 'flame', 'Liquidations'], ['market', 'globe', 'Market']].map(([v, ic, l]) =>
          el('button', { 'data-v': v, class: v === 'chart' ? 'on' : '', title: l, onclick: () => this.setView(v) }, el('i', { html: W.icon(ic) }), el('span', { class: 'lbl' }, l)))),
        el('div', { class: 'sep' }),
        symBtn, el('div', { class: 'sep' }), fav, more, el('div', { class: 'sep' }), typeBtn,
        btn('indBtn', 'indicator', 'Indicators', () => this.openIndicators(), 'Indicators ( / )'),
        btn('cmpBtn', 'compare', 'Compare', () => this.openSearch('', 'compare'), 'Compare / overlay another pair'),
        btn('alertBtn', 'bell', 'Alert', () => this.quickAlert(), 'Create alert at current price (Alt+A)'),
        btn('replayBtn', 'replay', 'Replay', () => this.toggleReplay(), 'Bar replay'),
        el('div', { class: 'grow' }),
        el('span', { id: 'ws', class: 'ws connecting', title: 'Live feed' }),
        el('button', { id: 'layoutBtn', class: 'tb', title: 'Chart layout', onclick: (e) => this.layoutMenu(e.currentTarget) }),
        btn('syncBtn', 'sync', '', (e) => this.syncMenu(e.currentTarget), 'Sync charts'),
        btn('undoBtn', 'undo', '', () => { if (!W.drawStore.undo()) W.toast('Nothing to undo'); }, 'Undo drawing (Ctrl+Z)'),
        btn('shotBtn', 'camera', '', () => this.screenshot(), 'Screenshot'),
        btn('cmdBtn', 'keyboard', '', () => this.openPalette(), 'Command palette (Ctrl+K)'),
        btn('setBtn', 'gear', '', () => this.openSettings(), 'Settings'),
        btn('fsBtn', 'fullscreen', '', () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.(), 'Fullscreen'));
      renderFav();
    },

    /* ---------- drawing toolbar ---------- */
    buildToolbar() {
      const bar = $('#tools');
      const groups = [['cursor'], ['trend', 'ray', 'extended', 'arrow'], ['hline', 'hray', 'vline'], ['channel', 'rect'], ['fib'], ['long', 'short'], ['frvp', 'avwap'], ['measure', 'text']];
      const keys = { trend: 'Alt+T', hline: 'Alt+H', vline: 'Alt+V', fib: 'Alt+F', rect: 'Alt+B', measure: 'Alt+M' };
      for (const g of groups) {
        for (const t of g) bar.append(el('button', { class: 'tool', 'data-t': t, title: (t === 'cursor' ? 'Cursor' : W.TOOLS[t].label) + (keys[t] ? ` (${keys[t]})` : ''), html: W.icon(t), onclick: () => this.setTool(t) }));
        bar.append(el('div', { class: 'tsep' }));
      }
      const toggle = (key, icon, title, after) => el('button', { class: 'tool tgl' + (W.settings[key] ? ' on' : ''), title, html: W.icon(icon), onclick: (e) => {
        W.settings[key] = !W.settings[key]; W.saveSettings(); e.currentTarget.classList.toggle('on', W.settings[key]); after?.(); } });
      bar.append(
        toggle('magnet', 'magnet', 'Magnet: snap to open/high/low/close'),
        toggle('stayInDrawing', 'lockTool', 'Stay in drawing mode'),
        toggle('hideDrawings', 'eyeOff', 'Hide all drawings', () => this.charts.forEach((c) => { c.overlay.sig = ''; })),
        el('button', { class: 'tool', title: 'Remove all drawings on this symbol', html: W.icon('trash'), onclick: () => this.clearDrawings() }));
      this.setTool('cursor');
    },
    setTool(t) {
      this.tool = t;
      $$('#tools .tool[data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
      this.charts.forEach((c) => { c.overlay.cancel(); c.overlay.tool = t; c.host.style.cursor = t === 'cursor' ? '' : 'crosshair'; });
    },
    clearDrawings() {
      const sym = this.active.symbol, n = W.drawStore.list(sym).length;
      if (!n) return W.toast('No drawings on ' + sym);
      W.drawStore.clear(sym); W.toast(`Removed ${n} drawing${n > 1 ? 's' : ''} — Ctrl+Z to undo`);
    },

    /* ---------- generic popup menu ---------- */
    menu(anchor, items, opts = {}) {
      this.closeMenu();
      const m = el('div', { class: 'menu' + (opts.cls ? ' ' + opts.cls : '') });
      for (const it of items) {
        if (it === '-') { m.append(el('div', { class: 'msep' })); continue; }
        if (it.header) { m.append(el('div', { class: 'mhead' }, it.header)); continue; }
        if (it.node) { m.append(it.node); continue; }
        m.append(el('button', { class: 'mi' + (it.on ? ' on' : ''), onclick: () => { if (!it.keep) this.closeMenu(); it.fn(); } },
          it.icon ? el('i', { html: W.icon(it.icon) }) : null, el('span', {}, it.label), it.hint ? el('kbd', {}, it.hint) : null, it.after || null));
      }
      document.body.append(m);
      const r = opts.at || anchor.getBoundingClientRect();
      const x = Math.min(r.left, innerWidth - m.offsetWidth - 8), y = r.bottom + 4;
      m.style.left = Math.max(8, x) + 'px'; m.style.top = (y + m.offsetHeight > innerHeight ? Math.max(8, r.top - m.offsetHeight - 4) : y) + 'px';
      this._menu = m;
      setTimeout(() => document.addEventListener('pointerdown', this._menuAway = (e) => { if (!m.contains(e.target)) this.closeMenu(); }, true));
      return m;
    },
    closeMenu() { this._menu?.remove(); this._menu = null; if (this._menuAway) document.removeEventListener('pointerdown', this._menuAway, true); },

    intervalMenu(anchor) {
      const groups = { Seconds: ['1s'], Minutes: ['1m', '3m', '5m', '15m', '30m'], Hours: ['1h', '2h', '4h', '6h', '8h', '12h'], Days: ['1d', '3d', '1w', '1M'] };
      const items = [];
      const favs = W.settings.favIntervals;
      for (const [g, list] of Object.entries(groups)) {
        items.push({ header: g });
        for (const iv of list) {
          const star = el('span', { class: 'star' + (favs.includes(iv) ? ' on' : ''), title: 'Favorite', html: W.icon(favs.includes(iv) ? 'starFill' : 'star') });
          star.addEventListener('click', (e) => { e.stopPropagation(); this.toggleFavIv(iv); this.intervalMenu(anchor); });
          items.push({ label: W.intervalLabel(iv), on: this.active.interval === iv, fn: () => this.setInterval(iv), after: star });
        }
      }
      const inp = el('input', { placeholder: 'Custom: 10m, 45m, 5h, 2D, 2W, 3M…', class: 'iv-custom' });
      inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { if (this.setInterval(inp.value)) this.closeMenu(); } });
      const customFavs = favs.filter((f) => !W.NATIVE[f]);
      items.push('-', { header: 'Custom interval (built from smaller candles)' });
      for (const iv of customFavs) items.push({ label: W.intervalLabel(iv) + ' ✦', on: this.active.interval === iv, fn: () => this.setInterval(iv) });
      items.push({ node: el('div', { class: 'mpad' }, inp, el('button', { class: 'btn small', onclick: () => { if (this.setInterval(inp.value)) { const iv = W.parseInterval(inp.value); if (iv && !favs.includes(iv.code)) this.toggleFavIv(iv.code); this.closeMenu(); } } }, 'Add')) });
      this.menu(anchor, items, { cls: 'iv-menu' });
      setTimeout(() => inp.focus(), 0);
    },
    toggleFavIv(iv) {
      const f = W.settings.favIntervals;
      W.settings.favIntervals = f.includes(iv) ? f.filter((x) => x !== iv) : [...f, iv].sort((a, b) => W.parseInterval(a).sec - W.parseInterval(b).sec);
      W.saveSettings(); this.renderFav();
    },
    typeMenu(anchor) {
      const w = this.active;
      const mk = ([k, v]) => ({ label: v, on: w.type === k, fn: () => { w.setType(k); this.syncToolbar(); } });
      const all = Object.entries(W.CHART_TYPES);
      const items = [{ header: 'Time-based' }, ...all.filter(([k]) => !W.TRANSFORMED.has(k)).map(mk), '-', { header: 'Price-action (time-independent)' }, ...all.filter(([k]) => W.TRANSFORMED.has(k)).map(mk)];
      if (W.TRANSFORMED.has(w.type)) items.push({ label: W.CHART_TYPES[w.type] + ' settings…', icon: 'gear', fn: () => this.chartTypeSettings(w) });
      items.push('-', { header: 'Price scale' },
        ...[[0, 'Regular'], [1, 'Logarithmic'], [2, 'Percent'], [3, 'Indexed to 100']].map(([m, l]) => ({ label: l, on: w.scaleMode === m, fn: () => w.setScaleMode(m) })),
        { label: 'Invert scale', on: w.invert, fn: () => w.setInvert(!w.invert) });
      this.menu(anchor, items);
    },
    layoutMenu(anchor) {
      const saved = W.store.get('savedLayouts', {});
      const items = [{ header: 'Grid' }, ...Object.keys(LAYOUTS).map((k) => ({ label: LAYOUT_LABEL[k], hint: String(LAYOUTS[k]), on: this.state.layout === k, fn: () => this.applyLayout(k) })), '-', { header: 'Saved layouts' }];
      for (const name of Object.keys(saved)) {
        const del = el('span', { class: 'star', title: 'Delete', html: W.icon('x') });
        del.addEventListener('click', (e) => { e.stopPropagation(); delete saved[name]; W.store.set('savedLayouts', saved); this.layoutMenu(anchor); });
        items.push({ label: name, icon: 'layout', fn: () => this.loadSavedLayout(name), after: del });
      }
      items.push({ label: 'Save current layout as…', icon: 'save', fn: () => this.prompt('Save layout', 'Name', `Layout ${Object.keys(saved).length + 1}`, (n) => { this.save(); saved[n] = JSON.parse(JSON.stringify(this.state)); W.store.set('savedLayouts', saved); W.toast('Layout saved: ' + n, 'ok'); }) });
      this.menu(anchor, items);
    },
    loadSavedLayout(name) {
      const saved = W.store.get('savedLayouts', {})[name]; if (!saved) return;
      this.charts.forEach((c) => c.destroy()); this.charts = []; this.active = null;
      this.state = JSON.parse(JSON.stringify(saved));
      this.applyLayout(this.state.layout);
      W.toast('Loaded layout: ' + name, 'ok');
    },
    prompt(title, label, value, cb) {
      const inp = el('input', { value: value || '' });
      const go = () => { const v = inp.value.trim(); if (!v) return; this.closeModal(); cb(v); };
      const box = this.modal(title, el('div', {}, el('div', { class: 'form' }, el('label', {}, el('span', {}, label), inp)), el('div', { class: 'actions' }, el('button', { class: 'btn primary', onclick: go }, 'OK'))));
      box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') go(); if (e.key === 'Escape') this.closeModal(); });
      inp.focus(); inp.select();
    },
    chartTypeSettings(w) {
      const t = w.type, o = JSON.parse(JSON.stringify(w.typeOpts[t] || W.chartTypes.defaults[t]));
      const form = el('div', { class: 'form' });
      const num = (label, get, set, step = 'any') => { const i = el('input', { type: 'number', step, value: get(), oninput: (e) => set(parseFloat(e.target.value)) }); form.append(el('label', {}, el('span', {}, label), i)); };
      if (o.box) {
        const mode = el('select', { onchange: (e) => { o.box.mode = e.target.value; } }, ...[['atr', 'ATR (auto)'], ['pct', 'Percent of price'], ['fixed', 'Fixed price']].map(([v, l]) => el('option', { value: v, selected: o.box.mode === v }, l)));
        form.append(el('label', {}, el('span', {}, 'Box size method'), mode));
        num('Value (ATR length / % / price)', () => o.box.value, (v) => { o.box.value = v; });
      }
      if (t === 'pnf') num('Reversal (boxes)', () => o.reversal, (v) => { o.reversal = v; }, 1);
      if (t === 'linebreak') num('Line count', () => o.lines, (v) => { o.lines = v; }, 1);
      if (t === 'kagi') num('Reversal %', () => o.reversal, (v) => { o.reversal = v; }, 0.1);
      this.modal(W.CHART_TYPES[t] + ' settings', el('div', {}, form, el('p', { class: 'hint' }, 'Built from the loaded candles; scroll left to load more history.'),
        el('div', { class: 'actions' }, el('button', { class: 'btn primary', onclick: () => { w.setType(t, o); this.closeModal(); } }, 'Apply'))));
    },
    syncMenu(anchor) {
      const s = W.settings.sync;
      const t = (k, l) => ({ label: l, on: s[k], keep: true, fn: () => { s[k] = !s[k]; W.saveSettings(); this.syncMenu(anchor); } });
      this.menu(anchor, [{ header: 'Sync across charts in layout' }, t('symbol', 'Symbol'), t('interval', 'Interval'), t('crosshair', 'Crosshair'), t('time', 'Date range (scroll/zoom)')]);
    },

    /* ---------- modal helper ---------- */
    modal(title, body, { wide, onClose } = {}) {
      this.closeModal();
      const box = el('div', { class: 'modal' + (wide ? ' wide' : '') },
        el('header', {}, el('h2', {}, title), el('button', { class: 'x', html: W.icon('x'), onclick: () => this.closeModal() })), body);
      const back = el('div', { class: 'backdrop', onpointerdown: (e) => { if (e.target === back) this.closeModal(); } }, box);
      document.body.append(back);
      requestAnimationFrame(() => back.classList.add('in'));
      this._modal = { back, onClose };
      return box;
    },
    closeModal() { if (!this._modal) return; const m = this._modal; this._modal = null; m.back.remove(); m.onClose?.(); },

    /* ---------- symbol search (with listing date / delisted date) ---------- */
    openSearch(initial = '', mode = 'symbol') {
      const input = el('input', { class: 'search-in', placeholder: mode === 'compare' ? 'Add a pair to compare…' : 'Search pair — e.g. BTC, SOLUSDT, PEPE', value: initial, spellcheck: 'false', autocomplete: 'off' });
      const chips = el('div', { class: 'chips' });
      const list = el('div', { class: 'results' });
      let filter = W.store.get('searchFilter', 'USDT'), sel = 0, rows = [], searchTok = null, searchTimer = null;
      for (const f of ['All', 'USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'Indices', 'Stocks & metals', 'Delisted']) {
        chips.append(el('button', { class: 'chip' + (f === filter ? ' on' : ''), onclick: (e) => { filter = f; W.store.set('searchFilter', f); $$('.chip', chips).forEach((c) => c.classList.remove('on')); e.currentTarget.classList.add('on'); run(); input.focus(); } }, f));
      }
      const legend = el('div', { class: 'search-legend' }, el('span', {}, '↑↓ navigate · Enter open · Shift+Enter compare · Ctrl+Enter alert · type SOL/ETH for a ratio chart'), el('span', {}, 'Date = first candle on Binance (how much history exists)'));
      const box = this.modal(mode === 'compare' ? 'Compare symbol' : 'Symbol search', el('div', { class: 'search' }, input, chips, list, legend));
      box.classList.add('search-modal');
      const QPRI = { USDT: 0, USDC: 1, FDUSD: 2, BTC: 3, ETH: 4, BNB: 5 };
      const run = () => {
        const rawQ = input.value.trim().toUpperCase().replace(/\s/g, '');
        const q = rawQ.replace(/[/-]/g, '');
        const T = W.data.tickers;
        // synthetic rows: dominance / totals, and ratio charts like SOL/ETH
        const extra = [];
        if (/^[A-Z0-9]+\/[A-Z0-9]+$/.test(rawQ) && W.indices.is(rawQ)) extra.push({ s: rawQ, syn: true, name: W.indices.meta(rawQ).name, desc: 'Ratio / spread chart', kind: 'ratio' });
        for (const x of W.indices.list()) if (filter === 'Indices' || (q && (x.s.replace('.', '').startsWith(q) || x.s.startsWith(rawQ)))) extra.push({ s: x.s, syn: true, name: x.s, desc: x.name, kind: x.kind });
        if (filter === 'Indices') { rows = extra; sel = 0; render(); return; }
        // stocks / ETFs / metals (Twelve Data) + gold token on Binance
        const tdRow = (p) => ({ s: p.s, td: true, name: p.s.slice(3).replace('@', ' · '), desc: p.name + (p.ex ? ' · ' + p.ex : ''), type: p.plan && p.plan !== 'Basic' ? 'paid plan' : p.type });
        const paxg = W.data.symbol('PAXGUSDT') ? [{ s: 'PAXGUSDT', td: true, name: 'PAXG', desc: 'Gold token, 1 oz · live via Binance, no key needed', type: 'Gold' }] : [];
        if (filter === 'Stocks & metals') {
          const local = (q ? W.tradfi.localMatches(rawQ) : W.tradfi.POPULAR).map(tdRow);
          rows = (q && !'PAXGGOLD'.includes(q) ? [] : paxg).concat(local); sel = 0; render();
          if (rawQ.length >= 1) {
            const token = searchTok = {};
            clearTimeout(searchTimer);
            searchTimer = setTimeout(async () => {
              try {
                const res = (await W.tradfi.search(rawQ)).filter((r) => !rows.some((x) => x.s === r.s)).map(tdRow);
                if (token !== searchTok) return;
                rows = rows.concat(res); render();
              } catch (e) { if (token === searchTok) { rows = rows.concat([{ td: true, err: e.message }]); render(); } }
            }, 400);
          }
          return;
        }
        if (q && filter === 'All') extra.push(...W.tradfi.localMatches(rawQ).slice(0, 4).map(tdRow));
        let src = W.data.symbols;
        if (filter === 'Delisted') src = src.filter((s) => s.st !== 'TRADING');
        else if (filter !== 'All') src = src.filter((s) => s.q === filter);
        const scored = [];
        for (const s of src) {
          let sc;
          if (!q) sc = 5;
          else if (s.b === q) sc = 0;
          else if (s.s === q) sc = 0;
          else if (s.s.startsWith(q)) sc = 1;
          else if (s.b.startsWith(q)) sc = 2;
          else if (s.s.includes(q)) sc = 3;
          else continue;
          scored.push({ s, sc, live: s.st === 'TRADING' ? 0 : 1, qp: QPRI[s.q] ?? 9, vol: T.get(s.s)?.q || 0 });
        }
        scored.sort((a, b) => a.sc - b.sc || a.live - b.live || (q ? a.qp - b.qp : 0) || b.vol - a.vol);
        rows = extra.concat(scored.slice(0, 60).map((x) => x.s));
        sel = 0;
        render();
      };
      const render = () => {
        list.innerHTML = '';
        if (!rows.length) { list.append(el('div', { class: 'empty' }, W.data.symbols.length ? 'No matching pairs' : 'Symbol list unavailable — check connection')); return; }
        rows.forEach((s, i) => {
          if (s.td) {
            if (s.err) { list.append(el('div', { class: 'empty' }, s.err)); return; }
            const qd = W.data.tickers.get(s.s) || W.tradfi.quote(s.s);
            list.append(el('div', { class: 'res syn' + (i === sel ? ' sel' : ''), onclick: () => pick(s.s) },
              el('button', { class: 'star' + (W.watchlist.has(s.s) ? ' on' : ''), title: 'Add to watchlist', html: W.icon(W.watchlist.has(s.s) ? 'starFill' : 'star'), onclick: (e) => { e.stopPropagation(); W.watchlist.toggle(s.s); render(); } }),
              el('span', { class: 'pair' }, el('b', {}, s.name)), el('span', { class: 'badge idx' }, (s.type || 'stock').toLowerCase()),
              el('span', { class: 'since' }, s.desc), el('span', { class: 'rpx' }, qd ? W.fmtPrice(qd.c, qd.c >= 1 ? 2 : W.autoDecimals(qd.c)) : ''),
              el('span', { class: 'rchg ' + (qd && qd.chg >= 0 ? 'up' : 'down') }, qd && qd.chg != null ? W.fmtPct(qd.chg) : '')));
            return;
          }
          if (s.syn) {
            const qd = W.indexQuote(s.s);
            const val = qd ? (s.kind === 'cap' ? '$' + W.fmtCompact(qd.c) : s.kind === 'pct' ? qd.c.toFixed(2) + '%' : W.fmtPrice(qd.c, W.autoDecimals(qd.c) + 1)) : '';
            list.append(el('div', { class: 'res syn' + (i === sel ? ' sel' : ''), onclick: () => pick(s.s) },
              el('button', { class: 'star' + (W.watchlist.has(s.s) ? ' on' : ''), title: 'Add to watchlist', html: W.icon(W.watchlist.has(s.s) ? 'starFill' : 'star'), onclick: (e) => { e.stopPropagation(); W.watchlist.toggle(s.s); render(); } }),
              el('span', { class: 'pair' }, el('b', {}, s.name)), el('span', { class: 'badge idx' }, s.kind === 'ratio' ? 'ratio' : 'index'),
              el('span', { class: 'since' }, s.desc), el('span', { class: 'rpx' }, val),
              el('span', { class: 'rchg ' + (qd && qd.chg >= 0 ? 'up' : 'down') }, qd ? (s.kind === 'pct' ? (qd.chg >= 0 ? '+' : '') + qd.chg.toFixed(2) + 'pp' : W.fmtPct(qd.chg)) : '')));
            return;
          }
          const t = W.data.tickers.get(s.s);
          const dateEl = el('span', { class: 'since' }, '…');
          const star = el('button', { class: 'star' + (W.watchlist.has(s.s) ? ' on' : ''), title: 'Add to watchlist', html: W.icon(W.watchlist.has(s.s) ? 'starFill' : 'star'),
            onclick: (e) => { e.stopPropagation(); W.watchlist.toggle(s.s); render(); } });
          const row = el('div', { class: 'res' + (i === sel ? ' sel' : '') + (s.st !== 'TRADING' ? ' dead' : ''), onclick: () => pick(s.s) },
            star,
            el('span', { class: 'pair' }, el('b', {}, s.b), el('small', {}, '/' + s.q)),
            s.st !== 'TRADING' ? el('span', { class: 'badge dead' }, s.st === 'BREAK' ? 'delisted' : s.st.toLowerCase()) : el('span', { class: 'badge' }, 'spot'),
            dateEl,
            el('span', { class: 'rpx' }, t && s.st === 'TRADING' ? W.fmtPrice(t.c, W.decimalsFromTick(s.tick)) : ''),
            el('span', { class: 'rchg ' + (t && t.chg >= 0 ? 'up' : 'down') }, t && s.st === 'TRADING' ? W.fmtPct(t.chg) : ''));
          list.append(row);
          const fill = (d) => {
            if (!d || !d.first) { dateEl.textContent = '—'; return; }
            if (s.st !== 'TRADING' && d.last) {
              dateEl.innerHTML = `<b>${W.fmtDate(d.first)}</b> → <span class="warn">${W.fmtDate(d.last)}</span>`;
              dateEl.title = `Listed ${W.fmtDate(d.first)}; last candle ${W.fmtDate(d.last)} (${W.ago(d.last)} ago) — this chart has stale data`;
            } else {
              dateEl.innerHTML = `<b>${W.fmtDate(d.first)}</b> <small>${W.ago(d.first)}</small>`;
              dateEl.title = `First candle on Binance: ${W.fmtDate(d.first)} — ${W.ago(d.first)} of history`;
              dateEl.classList.toggle('fresh', Date.now() / 1000 - d.first < 90 * 86400);
            }
          };
          const cached = W.data.datesCache[s.s];
          if (cached && (s.st === 'TRADING' || cached.last)) fill(cached);
          else if (i < 25) W.data.getDates(s.s).then((d) => { if (row.isConnected) fill(d); });
          else dateEl.textContent = '';
        });
        list.children[sel]?.scrollIntoView({ block: 'nearest' });
      };
      const pick = (sym, how) => {
        this.closeModal();
        if (how === 'alert') { const t = W.data.tickers.get(sym); this.alertDialog(sym, t?.c); return; }
        if (mode === 'compare' || how === 'compare') this.active.addCompare(sym);
        else this.loadSymbol(sym);
      };
      input.addEventListener('input', run);
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'ArrowDown') { sel = Math.min(rows.length - 1, sel + 1); render(); e.preventDefault(); }
        else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); render(); e.preventDefault(); }
        else if (e.key === 'Enter' && rows[sel]) pick(rows[sel].s, e.shiftKey ? 'compare' : (e.ctrlKey || e.metaKey) ? 'alert' : null);
        else if (e.key === 'Escape') this.closeModal();
      });
      run();
      input.focus(); input.setSelectionRange(input.value.length, input.value.length);
    },

    /* ---------- indicators dialog ---------- */
    openIndicators() {
      const w = this.active;
      const input = el('input', { class: 'search-in', placeholder: 'Search indicators…' });
      const list = el('div', { class: 'ind-list' });
      const info = el('div', { class: 'ind-info' });
      const render = () => {
        const q = input.value.trim().toLowerCase();
        list.innerHTML = '';
        const groups = {};
        // ---- My scripts ----
        const mine = W.scripts.list().filter((s) => !q || s.name.toLowerCase().includes(q));
        list.append(el('div', { class: 'ind-group mine' }, 'My scripts', el('button', { class: 'btn small primary new-script', onclick: () => W.scripts.openEditor(null, w) }, '+ New script')));
        if (!mine.length) list.append(el('div', { class: 'ind-empty' }, q ? 'No scripts match.' : 'Write your own indicator in JavaScript with Pine-style helpers (ta.rsi, plot, signal…). Start from an example in the editor.'));
        for (const s of mine) {
          const id = 'script:' + s.id, count = w.indicators.filter((x) => x.id === id).length;
          list.append(el('div', { class: 'ind-item script-item' },
            el('button', { class: 'si-add', title: 'Add to chart', onclick: () => { w.addIndicator(id); render(); } }, el('span', {}, s.name), count ? el('span', { class: 'count' }, '×' + count) : null, el('span', { class: 'where' }, s.overlay ? 'overlay' : 'pane')),
            el('button', { class: 'si-btn', title: 'Edit code', html: W.icon('gear'), onclick: () => W.scripts.openEditor(s.id, w) }),
            el('button', { class: 'si-btn', title: 'Delete script', html: W.icon('trash'), onclick: () => { W.scripts.remove(s.id); render(); } })));
        }
        for (const d of W.indicators.defs) {
          if (d.script) continue;
          if (q && !(d.name.toLowerCase().includes(q) || d.short.toLowerCase().includes(q))) continue;
          (groups[d.group] = groups[d.group] || []).push(d);
        }
        for (const [g, defs] of Object.entries(groups)) {
          list.append(el('div', { class: 'ind-group' }, g));
          for (const d of defs) {
            const count = w.indicators.filter((x) => x.id === d.id).length;
            list.append(el('button', { class: 'ind-item', onclick: () => { w.addIndicator(d.id); render(); } },
              el('span', {}, d.name), el('small', {}, d.short), count ? el('span', { class: 'count' }, '×' + count) : null,
              el('span', { class: 'where' }, d.pane === 'new' ? 'pane' : 'overlay')));
          }
        }
        info.textContent = `${w.indicators.length} on this chart · no limit`;
        renderTpl();
      };
      const tplBox = el('div', { class: 'tpl' });
      const renderTpl = () => {
        const tpls = W.store.get('indTemplates', {});
        tplBox.innerHTML = '';
        tplBox.append(el('span', { class: 'dim small' }, 'Templates:'));
        for (const name of Object.keys(tpls)) {
          tplBox.append(el('span', { class: 'chip tpl-chip' }, el('button', { title: 'Apply (adds these indicators)', onclick: () => { for (const x of tpls[name]) w.addIndicator(x.id, x.params, x); render(); W.toast('Applied template ' + name, 'ok'); } }, name),
            el('button', { class: 'x', title: 'Delete template', html: W.icon('x'), onclick: () => { delete tpls[name]; W.store.set('indTemplates', tpls); renderTpl(); } })));
        }
        tplBox.append(el('button', { class: 'chip', onclick: () => {
          if (!w.indicators.length) return W.toast('Add some indicators first');
          const name = (window.prompt('Template name', 'My setup') || '').trim(); if (!name) return;
          tpls[name] = w.indicators.map((x) => ({ id: x.id, params: x.params, style: x.style })); W.store.set('indTemplates', tpls); renderTpl();
        } }, '+ Save current'));
      };
      input.addEventListener('input', render);
      input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') this.closeModal(); if (e.key === 'Enter') { const b = $('.ind-item', list); b?.click(); } });
      this.modal('Indicators', el('div', { class: 'ind-dialog' }, input, tplBox, list, info));
      render(); input.focus();
    },
    indicatorSettings(w, ind) {
      const def = W.indicators.byId.get(ind.id);
      const vals = { ...ind.params };
      const style = JSON.parse(JSON.stringify(ind.style));
      const tabs = el('div', { class: 'tabs' });
      const pages = {};
      const page = (name, node) => { pages[name] = node; tabs.append(el('button', { class: 'tab', 'data-t': name, onclick: () => show(name) }, name)); };
      const show = (name) => { $$('.tab', tabs).forEach((b) => b.classList.toggle('on', b.dataset.t === name)); Object.entries(pages).forEach(([k, n]) => { n.style.display = k === name ? '' : 'none'; }); };
      // Inputs
      const inputs = el('div', { class: 'form' });
      let lastGroup = null;
      for (const p of def.params) {
        if (p.group && p.group !== lastGroup) { lastGroup = p.group; inputs.append(el('div', { class: 'fhead' }, p.group)); }
        let inp;
        if (p.type === 'select') inp = el('select', { onchange: (e) => { vals[p.key] = e.target.value; } }, ...p.options.map((o) => el('option', { value: o, selected: vals[p.key] === o }, o)));
        else if (p.type === 'bool') inp = el('input', { type: 'checkbox', class: 'bool-in', checked: !!vals[p.key], onchange: (e) => { vals[p.key] = e.target.checked; } });
        else if (p.type === 'text') { inp = el('input', { type: 'text', value: vals[p.key] ?? '', spellcheck: 'false', oninput: (e) => { vals[p.key] = e.target.value; } }); inp.addEventListener('keydown', (e) => e.stopPropagation()); }
        else inp = el('input', { type: 'number', value: vals[p.key], step: p.step || (p.type === 'int' ? 1 : 'any'), min: p.min, max: p.max, oninput: (e) => { vals[p.key] = p.type === 'int' ? parseInt(e.target.value, 10) : parseFloat(e.target.value); } });
        inputs.append(el('label', { title: p.tip || '' }, el('span', {}, p.label, p.tip ? el('i', { class: 'tip-i' }, ' ⓘ') : null), inp));
      }
      if (!def.params.length) inputs.append(el('p', { class: 'hint' }, 'This indicator has no inputs.'));
      page('Inputs', inputs);
      // Style
      const sty = el('div', { class: 'style-list' });
      for (const pl of def.plots) {
        const ps = style.plots[pl.key];
        sty.append(el('div', { class: 'sty-row' },
          el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: ps.visible, onchange: (e) => { ps.visible = e.target.checked; } }), el('span', {}, pl.title)),
          el('input', { type: 'color', value: ps.color.slice(0, 7), oninput: (e) => { ps.color = e.target.value; } }),
          pl.type !== 'hist' ? el('select', { title: 'Width', onchange: (e) => { ps.width = +e.target.value; } }, ...[1, 2, 3, 4].map((v) => el('option', { value: v, selected: ps.width === v }, v + 'px'))) : el('span'),
          pl.type === 'line' || pl.type === 'step' ? el('select', { title: 'Line style', onchange: (e) => { ps.lineStyle = +e.target.value; } }, ...[[0, 'Solid'], [2, 'Dashed'], [1, 'Dotted'], [3, 'Large dash']].map(([v, l]) => el('option', { value: v, selected: ps.lineStyle === v }, l))) : el('span'),
          el('label', { class: 'chk', title: 'Show value label on price scale' }, el('input', { type: 'checkbox', checked: ps.lastValue ?? true, onchange: (e) => { ps.lastValue = e.target.checked; } }), el('span', { class: 'small' }, 'label'))));
      }
      if (def.fill) sty.append(el('div', { class: 'sty-row' }, el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: style.fill, onchange: (e) => { style.fill = e.target.checked; } }), el('span', {}, 'Background fill')),
        def.fill[2] !== 'cloud' ? el('input', { type: 'color', value: (style.fillColor || def.fill[2]).slice(0, 7), oninput: (e) => { style.fillColor = e.target.value + '22'; } }) : el('span')));
      if (def.custom === 'pivots' || def.plots.length) sty.append(el('div', { class: 'sty-row' }, el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: style.labels, onchange: (e) => { style.labels = e.target.checked; } }), el('span', {}, def.custom === 'pivots' ? 'Level labels' : 'Price-scale labels (all)'))));
      if (def.pane === 'new') {
        const lv = el('div', { class: 'levels' });
        const renderLv = () => {
          lv.innerHTML = '';
          lv.append(el('div', { class: 'fhead' }, 'Levels'));
          style.levels.forEach((l, k) => lv.append(el('div', { class: 'sty-row' },
            el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: l.visible, onchange: (e) => { l.visible = e.target.checked; } }), el('span', {}, 'Level')),
            el('input', { type: 'number', step: 'any', value: l.value, oninput: (e) => { l.value = parseFloat(e.target.value); } }),
            el('input', { type: 'color', value: (l.color || '#5d6577').slice(0, 7), oninput: (e) => { l.color = e.target.value; } }),
            el('button', { class: 'btn small', onclick: () => { style.levels.splice(k, 1); renderLv(); } }, 'Remove'))));
          lv.append(el('button', { class: 'btn small', onclick: () => { style.levels.push({ value: 0, visible: true, color: null }); renderLv(); } }, '+ Add level'));
        };
        renderLv(); sty.append(lv);
      }
      page('Style', sty);
      // Visibility by timeframe
      const vis = el('div', { class: 'chks' });
      const tf = style.tf || { s: true, m: true, h: true, d: true, w: true, M: true };
      for (const [k, l] of [['s', 'Seconds'], ['m', 'Minutes'], ['h', 'Hours'], ['d', 'Days'], ['w', 'Weeks'], ['M', 'Months']])
        vis.append(el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: tf[k] !== false, onchange: (e) => { tf[k] = e.target.checked; style.tf = tf; } }), el('span', {}, l)));
      vis.append(el('p', { class: 'hint' }, 'Hide this indicator automatically on timeframes you don’t use it on.'));
      page('Visibility', vis);
      const apply = el('button', { class: 'btn primary', onclick: () => {
        for (const p of def.params) if ((p.type === 'int' || p.type === 'float') && !isFinite(vals[p.key])) vals[p.key] = p.def;
        w.updateIndicator(ind.uid, vals, style); this.closeModal(); } }, 'Apply');
      const reset = el('button', { class: 'btn', onclick: () => { w.updateIndicator(ind.uid, W.indicators.defaultsOf(def), W.indicatorStyleFor(def)); this.closeModal(); } }, 'Defaults');
      const body = el('div', { class: 'ind-settings' }, tabs, ...Object.values(pages), el('div', { class: 'actions' }, reset, apply));
      this.modal(def.name, body);
      show(def.params.length ? 'Inputs' : 'Style');
    },
    indicatorMenu(anchor, w, ind) {
      const def = W.indicators.byId.get(ind.id);
      const i = w.indicators.indexOf(ind);
      this.menu(anchor, [
        { label: 'Settings…', icon: 'gear', fn: () => this.indicatorSettings(w, ind) },
        def.script && { label: 'Edit script code…', icon: 'data', fn: () => W.scripts.openEditor(def.script, w) },
        def.plots.length && { label: 'Add alert…', icon: 'bell', fn: () => this.indicatorAlert(w, ind) },
        { label: 'Duplicate', icon: 'copy', fn: () => w.addIndicator(ind.id, ind.params, { style: ind.style }) },
        { label: ind.hidden ? 'Show' : 'Hide', icon: 'eye', fn: () => w.toggleIndicator(ind.uid) },
        i > 0 && { label: 'Move up (draw order / pane order)', fn: () => { w.indicators.splice(i, 1); w.indicators.splice(i - 1, 0, ind); w.rebuildSeries(); w.legendBuilt = false; w.updateLegend(); w.changed(); } },
        i < w.indicators.length - 1 && { label: 'Move down', fn: () => { w.indicators.splice(i, 1); w.indicators.splice(i + 1, 0, ind); w.rebuildSeries(); w.legendBuilt = false; w.updateLegend(); w.changed(); } },
        { label: 'Copy to all charts in layout', icon: 'layout', fn: () => this.charts.forEach((c) => { if (c !== w) c.addIndicator(ind.id, ind.params, { style: ind.style }); }) },
        '-',
        { label: 'Remove', icon: 'trash', fn: () => w.removeIndicator(ind.uid) },
      ].filter(Boolean));
    },
    indicatorAlert(w, ind) {
      const def = W.indicators.byId.get(ind.id);
      const plot = el('select', {}, ...def.plots.map((p) => el('option', { value: p.key }, p.title)));
      const cond = el('select', {}, ...[['cross', 'Crossing'], ['above', 'Crossing up'], ['below', 'Crossing down'], ['gt', 'Moves above'], ['lt', 'Moves below']].map(([v, l]) => el('option', { value: v }, l)));
      const tgt = el('select', {}, el('option', { value: 'value' }, 'Value'), ...def.plots.map((p) => el('option', { value: 'plot:' + p.key }, p.title)));
      const lastV = ind.out?.[def.plots[0].key]?.at(-1);
      const val = el('input', { type: 'number', step: 'any', value: def.levels?.[0] ?? (lastV != null ? +lastV.toPrecision(6) : 0) });
      const once = el('select', {}, el('option', { value: '1' }, 'Only once'), el('option', { value: '0' }, 'Every time'));
      const note = el('input', { placeholder: 'Message (optional)' });
      tgt.addEventListener('change', () => { val.disabled = tgt.value !== 'value'; });
      const go = () => {
        const isPlot = tgt.value.startsWith('plot:');
        const tk = isPlot ? tgt.value.slice(5) : null;
        if (isPlot && tk === plot.value) return W.toast('Pick a different line to compare with', 'err');
        W.alerts.add({ kind: 'ind', symbol: w.symbol, interval: w.interval, ind: { id: ind.id, params: ind.params }, plot: plot.value, cond: cond.value, once: once.value === '1', note: note.value,
          label: `${def.short} ${def.plots.find((p) => p.key === plot.value).title}`, target: isPlot ? { type: 'plot', key: tk, label: def.plots.find((p) => p.key === tk).title } : { type: 'value', v: +val.value }, price: 0 });
        this.closeModal();
      };
      this.modal(`Alert · ${def.short} on ${w.symbolName()} ${W.intervalLabel(w.interval)}`, el('div', {},
        el('div', { class: 'form' }, el('label', {}, el('span', {}, 'Line'), plot), el('label', {}, el('span', {}, 'Condition'), cond), el('label', {}, el('span', {}, 'Compared to'), tgt),
          el('label', {}, el('span', {}, 'Value'), val), el('label', {}, el('span', {}, 'Trigger'), once), el('label', {}, el('span', {}, 'Message'), note)),
        el('p', { class: 'hint' }, 'Checked on every live tick while a chart with this indicator (same pair + timeframe) is open.'),
        el('div', { class: 'actions' }, el('button', { class: 'btn primary', onclick: go }, 'Create'))));
    },
    drawingAlert(w, d) {
      const cond = el('select', {}, el('option', { value: 'cross' }, 'Crossing'), el('option', { value: 'above' }, 'Crossing up'), el('option', { value: 'below' }, 'Crossing down'));
      const once = el('select', {}, el('option', { value: '1' }, 'Only once'), el('option', { value: '0' }, 'Every time'));
      const note = el('input', { placeholder: 'Message (optional)' });
      const now = W.drawingPriceAt(d, Date.now() / 1000);
      this.modal('Alert on ' + W.TOOLS[d.type].label.toLowerCase(), el('div', {},
        el('div', { class: 'form' }, el('label', {}, el('span', {}, 'Condition'), cond), el('label', {}, el('span', {}, 'Trigger'), once), el('label', {}, el('span', {}, 'Message'), note)),
        el('p', { class: 'hint' }, now != null ? `The line is at ${w.fmtAxis(now)} right now and the alert follows it as it slopes.` : 'This line is not active at the current time (segment ends before now) — extend it or use a ray.'),
        el('div', { class: 'actions' }, el('button', { class: 'btn primary', onclick: () => { W.alerts.add({ kind: 'draw', symbol: w.symbol, drawingId: d.id, label: W.TOOLS[d.type].label, cond: cond.value, once: once.value === '1', note: note.value, price: now || 0 }); this.closeModal(); } }, 'Create'))));
    },
    calibrateIndex(sym) {
      const meta = W.indices.meta(sym), raw = W.indices.rawNow(sym), cal = W.indices.calibrations()[sym];
      if (raw == null) return W.toast('Index data still loading, try again in a few seconds');
      const fmt = (v) => meta.kind === 'pct' ? v.toFixed(3) + '%' : '$' + W.fmtCompact(v);
      const inp = el('input', { type: 'number', step: 'any', placeholder: meta.kind === 'pct' ? 'e.g. 8.19' : 'e.g. 2130000000000' });
      const reload = () => this.charts.forEach((c) => { if (c.symbol === sym || c.compares.some((x) => x.symbol === sym)) c.load(); });
      const go = () => {
        const v = parseFloat(inp.value); if (!(v > 0)) return W.toast('Enter the value shown on TradingView', 'err');
        if (W.indices.calibrate(sym, v)) { this.closeModal(); reload(); W.toast(`${sym} now matches ${fmt(v)}`, 'ok'); }
      };
      const box = this.modal('Match TradingView · ' + sym, el('div', {},
        el('p', { class: 'hint' }, `TradingView doesn't publish the exact coin list behind CRYPTOCAP:${sym}, so free data can't reproduce it to the decimal. Type the value TradingView shows right now and Wick scales this index to it (history and live). Redo it now and then if they drift.`),
        el('div', { class: 'form' }, el('label', {}, el('span', {}, 'Wick (uncalibrated)'), el('b', {}, fmt(raw))), el('label', {}, el('span', {}, 'TradingView value'), inp)),
        el('div', { class: 'actions' },
          cal ? el('button', { class: 'btn', onclick: () => { W.indices.resetCalibration(sym); this.closeModal(); reload(); W.toast(sym + ' back to uncalibrated'); } }, 'Reset') : null,
          el('button', { class: 'btn primary', onclick: go }, 'Match'))));
      box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') go(); if (e.key === 'Escape') this.closeModal(); });
      inp.focus();
    },
    watchlistMenu(anchor) {
      const L = W.watchlist.lists;
      this.menu(anchor, [
        { label: 'Add active symbol', icon: 'star', fn: () => { if (!W.watchlist.has(this.active.symbol)) W.watchlist.toggle(this.active.symbol); } },
        { label: 'Add all charts in layout', icon: 'layout', fn: () => this.charts.forEach((c) => { if (!W.watchlist.has(c.symbol)) W.watchlist.toggle(c.symbol); }) },
        '-',
        { label: 'New list…', fn: () => this.prompt('New watchlist', 'Name', '', (n) => W.watchlist.create(n)) },
        { label: 'Rename list…', fn: () => this.prompt('Rename watchlist', 'Name', L.active, (n) => W.watchlist.rename(L.active, n)) },
        { label: 'Delete list', icon: 'trash', fn: () => { if (confirm('Delete watchlist ' + L.active + '?')) W.watchlist.remove(L.active); } },
      ]);
    },

    /* ---------- alerts ---------- */
    quickAlert(price) {
      const w = this.active; const last = w.bars[w.bars.length - 1];
      this.alertDialog(w.symbol, price ?? last?.close);
    },
    alertDialog(symbol, price) {
      const p = el('input', { type: 'number', step: 'any', value: price != null ? +price.toPrecision(8) : '' });
      const cond = el('select', {}, el('option', { value: 'cross' }, 'Crossing'), el('option', { value: 'above' }, 'Crossing up'), el('option', { value: 'below' }, 'Crossing down'));
      const once = el('select', {}, el('option', { value: '1' }, 'Only once'), el('option', { value: '0' }, 'Every time'));
      const note = el('input', { placeholder: 'Message (optional)' });
      const go = () => { if (!p.value) return; W.alerts.add({ symbol, price: +p.value, cond: cond.value, once: once.value === '1', note: note.value }); this.closeModal(); };
      const box = this.modal('New alert · ' + symbol, el('div', {},
        el('div', { class: 'form' }, el('label', {}, el('span', {}, 'Condition'), cond), el('label', {}, el('span', {}, 'Price'), p), el('label', {}, el('span', {}, 'Trigger'), once), el('label', {}, el('span', {}, 'Message'), note)),
        el('p', { class: 'hint' }, 'Runs in your browser while Wick is open (sound + desktop notification).'),
        el('div', { class: 'actions' }, el('button', { class: 'btn primary', onclick: go }, 'Create'))));
      box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') go(); if (e.key === 'Escape') this.closeModal(); });
      p.focus(); p.select();
    },

    /* ---------- replay / screenshot / context menu ---------- */
    toggleReplay() {
      const w = this.active;
      if (w.replay || w.replayPicking) { w.stopReplay(); w.setStatus(''); return; }
      w.startReplayPick();
    },
    screenshot() {
      const c = this.active.screenshot();
      c.toBlob((blob) => {
        const a = el('a', { href: URL.createObjectURL(blob), download: `wick-${this.active.symbol}-${this.active.interval}-${Date.now()}.png` });
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        navigator.clipboard?.write?.([new ClipboardItem({ 'image/png': blob })]).then(() => W.toast('Screenshot saved & copied to clipboard', 'ok'), () => W.toast('Screenshot saved', 'ok'));
      });
    },
    contextMenu(e, w) {
      this.setActive(w);
      const r = w.host.getBoundingClientRect();
      const y = e.clientY - r.top;
      const price = w.mainSeries?.coordinateToPrice(y);
      const ptxt = price != null ? W.fmtPrice(price, w.decimals) : '';
      this.menu(null, [
        price != null && { label: `Add alert at ${ptxt}`, icon: 'bell', fn: () => this.alertDialog(w.symbol, price) },
        price != null && { label: `Horizontal line at ${ptxt}`, icon: 'hline', fn: () => {
          const t = w.overlay.xt(e.clientX - r.left) ?? w.bars[w.bars.length - 1].time;
          W.drawStore.snapshot(w.symbol); W.drawStore.list(w.symbol).push({ id: W.uid(), type: 'hline', pts: [{ t, p: price }], color: W.settings.drawColor, width: 2 }); W.drawStore.changed(); } },
        '-',
        { label: 'Reset chart view', hint: 'Alt+R', fn: () => this.resetView(w) },
        { label: 'Screenshot', icon: 'camera', fn: () => this.screenshot() },
        { label: 'Export chart data (CSV)', icon: 'download', fn: () => w.exportCSV() },
        w.synthetic && W.indices.parse(w.symbol)?.type === 'index' && { label: 'Match TradingView value…', icon: 'sync', fn: () => this.calibrateIndex(w.symbol) },
        !w.synthetic && { label: 'Liquidation heatmap for ' + w.symbolName(), icon: 'flame', fn: () => { if (this.view === 'liq') W.liqmap.show(w.symbol, true); else { this._liqForce = true; this.setView('liq'); } } },
        { label: w.replay ? 'Exit bar replay' : 'Bar replay from here…', icon: 'replay', fn: () => this.toggleReplay() },
        '-',
        { label: 'Remove drawings on ' + w.symbol, icon: 'trash', fn: () => this.clearDrawings() },
        { label: 'Remove all indicators', fn: () => [...w.indicators].forEach((i) => w.removeIndicator(i.uid)) },
      ].filter(Boolean), { at: { left: e.clientX, top: e.clientY, bottom: e.clientY } });
    },
    resetView(w = this.active) {
      w.chart.timeScale().resetTimeScale(); w.chart.timeScale().scrollToRealTime();
      w.chart.priceScale('right').applyOptions({ autoScale: true });
      w.chart.panes().forEach((_, i) => { try { w.chart.priceScale('right', i).applyOptions({ autoScale: true }); } catch { /* */ } });
    },

    /* ---------- settings ---------- */
    openSettings() {
      const s = W.settings;
      const zones = ['', 'UTC', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Hong_Kong', 'Asia/Tokyo', 'Australia/Sydney'];
      const tz = el('select', { onchange: (e) => { s.tz = e.target.value; W.saveSettings(); this.charts.forEach((c) => c.applyTheme()); } },
        ...zones.map((z) => el('option', { value: z, selected: s.tz === z }, z || `Local (${Intl.DateTimeFormat().resolvedOptions().timeZone})`)));
      const chk = (key, label, after) => el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: !!s[key], onchange: (e) => { s[key] = e.target.checked; W.saveSettings(); after?.(); } }), el('span', {}, label));
      const refresh = () => this.charts.forEach((c) => c.applyTheme());
      this.modal('Settings', el('div', {},
        el('div', { class: 'form' },
          el('label', {}, el('span', {}, 'Theme'), el('select', { onchange: (e) => this.setTheme(e.target.value) }, ...[['dark', 'Dark'], ['light', 'Light'], ['oled', 'OLED black']].map(([v, l]) => el('option', { value: v, selected: s.theme === v }, l)))),
          el('label', {}, el('span', {}, 'Time zone'), tz)),
        el('div', { class: 'chks' },
          chk('countdown', 'Countdown to bar close on price scale'),
          chk('grid', 'Grid lines', refresh),
          chk('magnetCrosshair', 'Crosshair snaps to close price', refresh),
          chk('sessionBreaks', 'Session breaks (day / week separators)', () => this.charts.forEach((c) => { c.overlay.sig = ''; })),
          chk('liqBubbles', 'Show real liquidations as bubbles on charts (futures pairs)', () => this.charts.forEach((c) => { c.overlay.sig = ''; }))),
        el('div', { class: 'fhead' }, 'Data sources · stocks & metals'),
        this.tdKeyBox(),
        el('div', { class: 'fhead' }, 'Keyboard'),
        el('div', { class: 'keys' }, ...[
          ['Type letters', 'Symbol search'], ['Type digits', 'Interval (e.g. 15, 4h, 2D)'], ['/', 'Indicators'], ['Ctrl+K', 'Command palette'],
          ['Hold Ctrl / ⌘', 'Snap crosshair & drawings to exact candle high/low/open/close'], ['Hold Shift', 'Keep a line flat while drawing'],
          ['Alt+T/H/V/F/B/M', 'Trend / H-line / V-line / Fib / Box / Measure'], ['Alt+A', 'Alert'], ['Alt+R', 'Reset view'], ['Del', 'Delete drawing'],
          ['Ctrl+Z', 'Undo drawing'], ['Space / ← →', 'Replay play / step back / step'], ['Double-click legend', 'Indicator settings'], ['Esc', 'Cancel']].map(([k, v]) => el('div', {}, el('kbd', {}, k), el('span', {}, v)))),
        el('p', { class: 'hint' }, 'Charts rendered with TradingView Lightweight Charts™ (open source, Apache 2.0) · data from Binance public API.'),
        el('div', { class: 'actions' }, el('button', { class: 'btn danger', onclick: () => { if (confirm('Reset all layouts, drawings, alerts and settings?')) { Object.keys(localStorage).filter((k) => k.startsWith('wick.')).forEach((k) => localStorage.removeItem(k)); location.reload(); } } }, 'Reset everything'))));
    },
    tdKeyBox() {
      const s = W.settings;
      const inp = el('input', { type: 'password', value: s.tdKey || '', placeholder: 'Paste your free Twelve Data API key', autocomplete: 'off', spellcheck: 'false' });
      const status = el('span', { class: 'td-status' }, s.tdKey ? `Key saved · ${W.tradfi.usage()} of ~800 free credits used today` : 'No key yet: stocks/metals use a demo key that only covers a few symbols (e.g. AAPL).');
      inp.addEventListener('keydown', (e) => e.stopPropagation());
      const saveKey = async () => {
        s.tdKey = inp.value.trim(); W.saveSettings();
        if (!s.tdKey) { status.textContent = 'Key removed.'; return; }
        status.textContent = 'Checking…';
        try { const u = await W.tradfi.testKey(); status.textContent = `✓ Key works · ${u.current_usage ?? W.tradfi.usage()} / ${u.plan_limit ?? 800} credits used today`; this.charts.forEach((c) => { if (c.isTradfi) c.load(); }); }
        catch (e) { status.textContent = '✗ ' + e.message; }
      };
      return el('div', { class: 'td-box' },
        el('p', { class: 'hint' }, 'Stocks, ETFs, and gold/silver/platinum/palladium spot come from Twelve Data. Get a free key (about 1 minute, no card) at twelvedata.com → Sign up → API keys. The key stays in this browser only. Tip: PAXG (gold token) works live with no key.'),
        el('div', { class: 'td-row' }, inp, el('button', { class: 'btn small', onclick: () => { inp.type = inp.type === 'password' ? 'text' : 'password'; } }, 'Show'), el('button', { class: 'btn small primary', onclick: saveKey }, 'Save & test')),
        status);
    },
    setTheme(t) {
      W.settings.theme = t; W.saveSettings();
      document.documentElement.dataset.theme = t;
      this.charts.forEach((c) => c.applyTheme());
    },

    /* ---------- command palette ---------- */
    openPalette() {
      const input = el('input', { class: 'search-in', placeholder: 'Type a command, indicator, interval or pair…' });
      const list = el('div', { class: 'results palette' });
      let sel = 0, items = [];
      const base = () => {
        const w = this.active;
        const cmds = [
          ...Object.keys(W.NATIVE).map((iv) => ({ label: 'Interval ' + W.intervalLabel(iv), kind: 'interval', fn: () => this.setInterval(iv) })),
          ...Object.entries(W.CHART_TYPES).map(([k, v]) => ({ label: 'Chart type: ' + v, kind: 'type', fn: () => { w.setType(k); this.syncToolbar(); } })),
          ...Object.keys(LAYOUTS).map((k) => ({ label: 'Layout: ' + LAYOUT_LABEL[k], kind: 'layout', fn: () => this.applyLayout(k) })),
          ...W.indicators.defs.map((d) => ({ label: 'Add ' + d.name + ' (' + d.short + ')', kind: 'indicator', fn: () => w.addIndicator(d.id) })),
          ...Object.entries(W.TOOLS).map(([k, v]) => ({ label: 'Draw: ' + v.label, kind: 'tool', fn: () => this.setTool(k) })),
          { label: 'Scale: Logarithmic', kind: 'scale', fn: () => w.setScaleMode(w.scaleMode === 1 ? 0 : 1) },
          { label: 'Scale: Percent', kind: 'scale', fn: () => w.setScaleMode(w.scaleMode === 2 ? 0 : 2) },
          { label: 'Bar replay', kind: 'action', fn: () => this.toggleReplay() },
          { label: 'Screenshot', kind: 'action', fn: () => this.screenshot() },
          { label: 'Create alert', kind: 'action', fn: () => this.quickAlert() },
          { label: 'Compare symbol…', kind: 'action', fn: () => this.openSearch('', 'compare') },
          { label: 'Reset chart view', kind: 'action', fn: () => this.resetView() },
          { label: 'Theme: Dark', kind: 'theme', fn: () => this.setTheme('dark') }, { label: 'Theme: Light', kind: 'theme', fn: () => this.setTheme('light') }, { label: 'Theme: OLED', kind: 'theme', fn: () => this.setTheme('oled') },
          { label: 'Open Screener', kind: 'panel', fn: () => W.panels.toggle('screener', true) }, { label: 'Open Order book', kind: 'panel', fn: () => W.panels.toggle('book', true) },
          { label: 'Open Live trades', kind: 'panel', fn: () => W.panels.toggle('trades', true) }, { label: 'Open Alerts', kind: 'panel', fn: () => W.panels.toggle('alerts', true) },
          { label: 'Toggle magnet', kind: 'action', fn: () => $$('#tools .tgl')[0].click() },
          { label: 'Remove all drawings on symbol', kind: 'action', fn: () => this.clearDrawings() },
          { label: 'Settings', kind: 'action', fn: () => this.openSettings() },
          { label: 'New script (custom indicator)…', kind: 'script', fn: () => W.scripts.openEditor(null, w) },
          ...W.scripts.list().map((sc) => ({ label: 'Add script: ' + sc.name, kind: 'script', fn: () => w.addIndicator('script:' + sc.id) })),
          ...W.indices.list().map((x) => ({ label: `Match TradingView: ${x.s}`, kind: 'index', fn: () => this.calibrateIndex(x.s) })),
          { label: 'Liquidation heatmap', kind: 'view', fn: () => this.setView('liq') },
          { label: 'Market overview (dominance, heatmap)', kind: 'view', fn: () => this.setView('market') },
          { label: 'Charts view', kind: 'view', fn: () => this.setView('chart') },
          { label: 'Export chart data (CSV)', kind: 'action', fn: () => w.exportCSV() },
          { label: 'Open Data window', kind: 'panel', fn: () => W.panels.toggle('data', true) },
          { label: 'Open Liquidations feed', kind: 'panel', fn: () => W.panels.toggle('liqs', true) },
          { label: 'Toggle session breaks', kind: 'action', fn: () => { W.settings.sessionBreaks = !W.settings.sessionBreaks; W.saveSettings(); this.charts.forEach((c) => { c.overlay.sig = ''; }); } },
          ...W.indices.list().map((x) => ({ label: `${x.s} — ${x.name}`, kind: 'index', fn: () => this.loadSymbol(x.s) })),
          ...W.tradfi.POPULAR.map((p) => ({ label: `${p.s.slice(3)} — ${p.name}`, kind: p.type.toLowerCase(), fn: () => this.loadSymbol(p.s) })),
        ];
        return cmds;
      };
      const all = base();
      const run = () => {
        const q = input.value.trim().toLowerCase();
        const words = q.split(/\s+/).filter(Boolean);
        items = words.length ? all.filter((c) => words.every((wd) => c.label.toLowerCase().includes(wd))) : all.filter((c) => c.kind !== 'interval' && c.kind !== 'tool');
        const iv = W.parseInterval(input.value.trim());
        if (iv && !iv.native) items.unshift({ label: 'Custom interval ' + W.intervalLabel(iv.code), kind: 'interval', fn: () => this.setInterval(iv.code) });
        if (q.length >= 2) {
          const Q = q.toUpperCase();
          const syms = W.data.symbols.filter((s) => s.st === 'TRADING' && (s.b === Q || s.s.startsWith(Q))).sort((a, b) => (a.b === Q ? 0 : 1) - (b.b === Q ? 0 : 1) || (W.data.tickers.get(b.s)?.q || 0) - (W.data.tickers.get(a.s)?.q || 0)).slice(0, 5);
          items = syms.map((s) => ({ label: s.b + '/' + s.q, kind: 'pair', fn: () => this.loadSymbol(s.s) })).concat(items);
        }
        items = items.slice(0, 80); sel = 0; render();
      };
      const render = () => {
        list.innerHTML = '';
        items.forEach((it, i) => list.append(el('div', { class: 'res' + (i === sel ? ' sel' : ''), onclick: () => { this.closeModal(); it.fn(); } }, el('span', { class: 'kind' }, it.kind), el('span', {}, it.label))));
        list.children[sel]?.scrollIntoView({ block: 'nearest' });
      };
      input.addEventListener('input', run);
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); render(); e.preventDefault(); }
        else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); render(); e.preventDefault(); }
        else if (e.key === 'Enter' && items[sel]) { const it = items[sel]; this.closeModal(); it.fn(); }
        else if (e.key === 'Escape') this.closeModal();
      });
      this.modal('Command palette', el('div', { class: 'search' }, input, list)).classList.add('search-modal');
      run(); input.focus();
    },

    /* quick interval entry when typing digits */
    openIntervalEntry(first) {
      const inp = el('input', { class: 'iv-entry', value: first });
      const hint = el('div', { class: 'iv-hint' });
      const box = el('div', { class: 'iv-pop' }, inp, hint);
      document.body.append(box);
      const parse = () => { const v = inp.value.trim(); return W.parseInterval(/^\d+$/.test(v) ? v + 'm' : v); };
      const upd = () => { const iv = parse(); hint.textContent = iv ? (iv.native ? 'Interval ' : 'Custom interval ') + W.intervalLabel(iv.code) : 'e.g. 5, 15, 4h, 1D, 2W'; };
      let closed = false;
      const close = () => { if (closed) return; closed = true; box.remove(); };
      inp.addEventListener('input', upd);
      inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { const iv = parse(); if (iv) this.setInterval(iv.code); close(); } if (e.key === 'Escape') close(); });
      inp.addEventListener('blur', close);
      upd(); inp.focus(); inp.setSelectionRange(1, 1);
    },

    /* Ctrl/⌘ held → crosshair & drawings snap to exact open/high/low/close */
    setSnap(on) {
      if (!!W.snapHeld === on) return;
      W.snapHeld = on;
      document.body.classList.toggle('snapping', on);
      this.charts.forEach((c) => c.chart.applyOptions({ crosshair: { mode: on ? 3 : (W.settings.magnetCrosshair ? 1 : 0) } }));
    },

    /* ---------- keyboard ---------- */
    bindKeys() {
      const snapKey = (e) => { if (e.key === 'Control' || e.key === 'Meta') this.setSnap(e.type === 'keydown'); };
      document.addEventListener('keydown', snapKey, true);
      document.addEventListener('keyup', snapKey, true);
      window.addEventListener('blur', () => this.setSnap(false));
      document.addEventListener('keydown', (e) => {
        const tag = (e.target.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'select' || tag === 'textarea' || e.target.isContentEditable) return;
        const w = this.active; if (!w) return;
        const k = e.key;
        if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'k') { e.preventDefault(); this.openPalette(); return; }
        if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') { e.preventDefault(); if (!W.drawStore.undo()) W.toast('Nothing to undo'); return; }
        if (k === 'Escape') {
          if (this._modal) return this.closeModal();
          if (this._menu) return this.closeMenu();
          if (w.replayPicking) { w.replayPicking = false; w.setStatus(''); return; }
          this.charts.forEach((c) => c.overlay.cancel());
          if (this.tool !== 'cursor') return this.setTool('cursor');
          w.overlay.select(null); return;
        }
        if (this._modal) return;
        if (this.view && this.view !== 'chart') return;
        if ((k === 'Delete' || k === 'Backspace') && w.overlay.selected) { e.preventDefault(); w.overlay.deleteSelected(); return; }
        if (w.replay && k === ' ') { e.preventDefault(); w.replayToggle(); return; }
        if (w.replay && k === 'ArrowRight') { e.preventDefault(); w.replayStep(); return; }
        if (w.replay && k === 'ArrowLeft') { e.preventDefault(); w.replayBack(); return; }
        if (e.altKey && !e.ctrlKey && !e.metaKey) {
          const map = { t: 'trend', h: 'hline', v: 'vline', f: 'fib', b: 'rect', m: 'measure' };
          const key = e.code.replace('Key', '').toLowerCase();
          if (map[key]) { e.preventDefault(); this.setTool(map[key]); return; }
          if (key === 'a') { e.preventDefault(); this.quickAlert(); return; }
          if (key === 'r') { e.preventDefault(); this.resetView(); return; }
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (k === '/') { e.preventDefault(); this.openIndicators(); return; }
        if (/^[0-9]$/.test(k)) { e.preventDefault(); this.openIntervalEntry(k); return; }
        if (/^[a-zA-Z]$/.test(k)) { e.preventDefault(); this.openSearch(k.toUpperCase()); }
      });
    },
  };

  window.addEventListener('DOMContentLoaded', () => app.boot());
})();
