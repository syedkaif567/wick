/* Wick — side panels: watchlist, order book, trades, alerts, screener */
'use strict';

(() => {
  /* ======================= ALERTS ======================= */
  const alerts = W.store.get('alerts', []);
  const lastPx = new Map();
  const saveAlerts = () => { W.store.set('alerts', alerts); W.bus.emit('alerts-changed'); };
  W.alerts = {
    list: () => alerts,
    add(a) {
      alerts.push({ id: W.uid(), active: true, created: Date.now(), cond: 'cross', once: true, ...a });
      saveAlerts();
      if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
      const what = a.kind === 'ind' ? `${a.label} vs ${a.target.type === 'plot' ? a.target.label : a.target.v}` : a.kind === 'draw' ? `${a.label || 'line'}` : W.fmtPrice(a.price, W.autoDecimals(a.price));
      W.toast(`Alert set: ${a.symbol} · ${what}`, 'ok');
    },
    remove(id) { const i = alerts.findIndex((x) => x.id === id); if (i >= 0) alerts.splice(i, 1); saveAlerts(); },
    toggle(id) { const a = alerts.find((x) => x.id === id); if (a) { a.active = !a.active; saveAlerts(); } },
    check(symbol, price) {
      const prev = lastPx.get(symbol); lastPx.set(symbol, price);
      if (prev == null) return;
      for (const a of alerts) {
        if (!a.active || a.symbol !== symbol || a.kind === 'ind') continue;
        let level = a.price;
        if (a.kind === 'draw') {
          const d = W.drawStore.list(symbol).find((x) => x.id === a.drawingId);
          if (!d) continue;
          level = W.drawingPriceAt(d, Date.now() / 1000);
          if (level == null) continue;
          a.price = level;
        }
        const crossUp = prev < level && price >= level, crossDn = prev > level && price <= level;
        const hit = a.cond === 'above' ? crossUp : a.cond === 'below' ? crossDn : crossUp || crossDn;
        if (!hit) continue;
        a.lastFired = Date.now();
        if (a.once) a.active = false;
        const what = a.kind === 'draw' ? ' ' + (a.label || 'line') + ' at' : '';
        fire(a, `${symbol} ${crossUp ? 'crossed above' : 'crossed below'}${what} ${W.fmtPrice(level, W.autoDecimals(level))}${a.note ? ' — ' + a.note : ''}`);
      }
    },
    /** indicator alerts are evaluated whenever an open chart with that indicator updates */
    checkIndicators(w) {
      for (const a of alerts) {
        if (!a.active || a.kind !== 'ind' || a.symbol !== w.symbol || a.interval !== w.interval) continue;
        const ind = w.indicators.find((i) => i.id === a.ind.id && JSON.stringify(i.params) === JSON.stringify(a.ind.params));
        if (!ind || !ind.out) continue;
        const arr = ind.out[a.plot]; if (!arr) continue;
        const n = arr.length, v = arr[n - 1];
        const tgt = a.target.type === 'plot' ? ind.out[a.target.key]?.[n - 1] : a.target.v;
        if (v == null || tgt == null) continue;
        const key = a.id, prev = indPrev.get(key); indPrev.set(key, { v, tgt });
        if (!prev) continue;
        const up = prev.v < prev.tgt && v >= tgt, dn = prev.v > prev.tgt && v <= tgt;
        const hit = a.cond === 'above' ? up : a.cond === 'below' ? dn : a.cond === 'gt' ? (v > tgt && prev.v <= prev.tgt) : a.cond === 'lt' ? (v < tgt && prev.v >= prev.tgt) : up || dn;
        if (hit) fire(a, `${a.symbol} ${W.intervalLabel(a.interval)}: ${a.label} ${up || a.cond === 'gt' ? 'crossed above' : 'crossed below'} ${a.target.type === 'plot' ? a.target.label : W.fmtCompact(tgt)}${a.note ? ' — ' + a.note : ''}`);
      }
    },
  };
  const indPrev = new Map();
  function fire(a, msg) {
    a.lastFired = Date.now();
    if (a.once) a.active = false;
    W.toast('⏰ ' + msg, 'warn', 9000); W.beep();
    try { if ('Notification' in window && Notification.permission === 'granted') new Notification('Wick alert', { body: msg }); } catch { /* */ }
    log.unshift({ t: Date.now(), msg }); if (log.length > 50) log.pop();
    saveAlerts();
  }
  W.alerts.notify = (msg) => fire({ once: false }, msg);
  W.alertableDrawing = (d) => ['trend', 'ray', 'extended', 'hline', 'hray', 'arrow'].includes(d.type);
  W.drawingPriceAt = (d, t) => {
    const [a, b] = d.pts;
    if (d.type === 'hline') return a.p;
    if (d.type === 'hray') return t >= a.t ? a.p : null;
    if (!b || b.t === a.t) return null;
    const v = a.p + (b.p - a.p) * (t - a.t) / (b.t - a.t);
    if ((d.type === 'trend' || d.type === 'arrow') && (t < Math.min(a.t, b.t) || t > Math.max(a.t, b.t))) return null;
    if (d.type === 'ray' && (t - a.t) * (b.t - a.t) < 0) return null;
    return v;
  };
  const log = [];
  W.bus.on('tickers', (arr) => { if (arr) for (const t of arr) W.alerts.check(t.s, +t.c); });
  W.bus.on('bar-update', ({ w, bar, replay }) => { if (replay) return; W.alerts.check(w.symbol, bar.close); W.alerts.checkIndicators(w); });

  /* ======================= WATCHLIST ======================= */
  const wls = W.store.get('watchlists', null) || { active: 'Main', lists: { Main: W.store.get('watchlist', ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'SUIUSDT']), Market: ['BTC.D', 'USDT.D', 'TOTAL', 'TOTAL2', 'TOTAL3', 'OTHERS.D', 'ETHBTC'] } };
  if (!wls.lists[wls.active]) wls.active = Object.keys(wls.lists)[0];
  let watch = wls.lists[wls.active];
  const flags = W.store.get('flags', {});
  const FLAG_COLORS = [null, '#ff5c7a', '#ff9f43', '#f5c84c', '#3ccf91', '#5b9cff', '#b67cff'];
  const saveW = () => { wls.lists[wls.active] = watch; W.store.set('watchlists', wls); };
  W.watchlist = {
    has: (s) => watch.includes(s),
    toggle(s) { watch = watch.includes(s) ? watch.filter((x) => x !== s) : [...watch, s]; saveW(); renderWatch(true); },
    list: () => watch,
    lists: wls,
    switchTo(name) { saveW(); wls.active = name; watch = wls.lists[name]; saveW(); renderWatchHeader(); renderWatch(true); },
    create(name) { if (!name || wls.lists[name]) return; wls.lists[name] = []; this.switchTo(name); },
    remove(name) { if (Object.keys(wls.lists).length < 2) return W.toast('Keep at least one list'); delete wls.lists[name]; this.switchTo(Object.keys(wls.lists)[0]); },
    rename(name, to) { if (!to || wls.lists[to]) return; wls.lists[to] = wls.lists[name]; delete wls.lists[name]; if (wls.active === name) wls.active = to; saveW(); renderWatchHeader(); },
  };
  function renderWatchHeader() {
    const sel = W.$('#p-watch .wl-pick'); if (!sel) return;
    sel.innerHTML = '';
    for (const n of Object.keys(wls.lists)) sel.append(W.el('option', { value: n, selected: n === wls.active }, `${n} (${wls.lists[n].length})`));
  }
  let watchRows = new Map(), watchSort = W.store.get('watchSort', null);
  function renderWatch(full) {
    const host = W.$('#p-watch .body'); if (!host) return;
    if (full || watchRows.size !== watch.length) {
      host.innerHTML = '';
      watchRows = new Map();
      let list = [...watch];
      if (watchSort) {
        const T = W.data.tickers;
        const key = { chg: (s) => T.get(s)?.chg ?? -1e9, vol: (s) => T.get(s)?.q ?? 0, sym: (s) => s }[watchSort.k];
        list.sort((a, b) => { const x = key(a), y = key(b); return (x > y ? 1 : x < y ? -1 : 0) * watchSort.d; });
      }
      for (const s of list) {
        const meta = W.data.symbol(s), im = !meta && W.indices?.meta(s);
        const price = W.el('span', { class: 'px' }), chg = W.el('span', { class: 'chg' }), vol = W.el('span', { class: 'vol' });
        const flag = W.el('i', { class: 'flag', title: 'Flag (click to cycle colour)', style: { background: flags[s] || '' } });
        flag.addEventListener('click', (e) => { e.stopPropagation(); const i = FLAG_COLORS.indexOf(flags[s] || null); const c = FLAG_COLORS[(i + 1) % FLAG_COLORS.length]; if (c) flags[s] = c; else delete flags[s]; W.store.set('flags', flags); flag.style.background = c || ''; flag.classList.toggle('on', !!c); });
        flag.classList.toggle('on', !!flags[s]);
        const row = W.el('div', { class: 'wl-row', draggable: 'true', onclick: () => W.app.loadSymbol(s) },
          W.el('span', { class: 'sym' }, flag, W.el('b', {}, meta ? meta.b : im ? im.name : W.tradfi?.meta(s) ? W.tradfi.meta(s).name : s), W.el('small', {}, meta ? meta.q : im ? (im.kind === 'pct' ? 'dom' : im.kind === 'cap' ? 'cap' : '') : W.tradfi?.meta(s) ? W.tradfi.meta(s).type.toLowerCase() : '')), price, chg, vol,
          W.el('button', { class: 'rm', title: 'Remove', html: W.icon('x'), onclick: (e) => { e.stopPropagation(); W.watchlist.toggle(s); } }));
        row.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', s));
        row.addEventListener('dragover', (e) => e.preventDefault());
        row.addEventListener('drop', (e) => {
          e.preventDefault(); const from = e.dataTransfer.getData('text/plain'); if (!from || from === s) return;
          watch = watch.filter((x) => x !== from); watch.splice(watch.indexOf(s), 0, from); watchSort = null; W.store.set('watchSort', null);
          saveW(); renderWatch(true);
        });
        host.append(row);
        watchRows.set(s, { row, price, chg, vol, last: null });
      }
      if (!watch.length) host.append(W.el('div', { class: 'empty' }, 'Your watchlist is empty. Press ★ in symbol search to add pairs.'));
    }
    const active = W.app?.active?.symbol;
    for (const [s, r] of watchRows) {
      const t = W.data.tickers.get(s) || W.indexQuote?.(s) || W.tradfi?.quote(s);
      r.row.classList.toggle('active', s === active);
      if (!t) continue;
      if (r.last !== null && t.c !== r.last) {
        r.price.classList.remove('flash-up', 'flash-down'); void r.price.offsetWidth;
        r.price.classList.add(t.c > r.last ? 'flash-up' : 'flash-down');
      }
      r.last = t.c;
      const im = !W.data.symbol(s) && W.indices?.meta(s);
      r.price.textContent = im && im.kind === 'cap' ? W.fmtCompact(t.c) : im && im.kind === 'pct' ? t.c.toFixed(2) + '%' : W.fmtPrice(t.c, W.data.symbol(s) ? W.decimalsFromTick(W.data.symbol(s).tick) : W.autoDecimals(t.c));
      r.chg.textContent = t.chg == null ? '' : W.fmtPct(t.chg); r.chg.className = 'chg ' + (t.chg >= 0 ? 'up' : 'down');
      r.vol.textContent = t.q ? W.fmtCompact(t.q) : '';
    }
  }
  const renderWatchSoon = W.rafThrottle(() => renderWatch(false));

  /* ======================= ORDER BOOK + TRADES (things a charting site usually doesn't give you) ======================= */
  let bookUnsub = null, tradesUnsub = null, bookSym = null, book = null, trades = [];
  let bookGroup = 0;
  function bindMarket(sym) {
    if (sym === bookSym) return;
    bookSym = sym; book = null; trades = [];
    bookUnsub?.(); tradesUnsub?.();
    const s = sym.toLowerCase();
    bookUnsub = W.data.stream.subscribe(`${s}@depth20@100ms`, (d) => { book = d; renderBookSoon(); });
    tradesUnsub = W.data.stream.subscribe(`${s}@aggTrade`, (d) => {
      trades.unshift({ p: +d.p, q: +d.q, sell: d.m, t: d.T });
      if (trades.length > 80) trades.length = 80;
      renderTradesSoon();
    });
    W.$('#p-book .sub').textContent = sym; W.$('#p-trades .sub').textContent = sym;
    renderBook(); renderTrades();
  }
  function groupLevels(levels, g, isBid) {
    if (!g) return levels.map(([p, q]) => [+p, +q]);
    const m = new Map();
    for (const [p, q] of levels) { const k = (isBid ? Math.floor(+p / g) : Math.ceil(+p / g)) * g; m.set(k, (m.get(k) || 0) + +q); }
    return [...m.entries()].sort((a, b) => isBid ? b[0] - a[0] : a[0] - b[0]);
  }
  function renderBook() {
    const host = W.$('#p-book .body'); if (!host) return;
    if (!W.$('#p-book').classList.contains('open')) return;
    if (!book) { host.innerHTML = '<div class="empty">Waiting for order book…</div>'; return; }
    const meta = W.data.symbol(bookSym); const dec = meta ? W.decimalsFromTick(meta.tick) : 4;
    const asks = groupLevels(book.asks, bookGroup, false).slice(0, 14).reverse();
    const bids = groupLevels(book.bids, bookGroup, true).slice(0, 14);
    const max = Math.max(...asks.map((x) => x[1]), ...bids.map((x) => x[1]), 1e-12);
    const sumA = asks.reduce((a, x) => a + x[1] * x[0], 0), sumB = bids.reduce((a, x) => a + x[1] * x[0], 0);
    const row = (p, q, cls) => `<div class="ob-row ${cls}"><i style="width:${(q / max * 100).toFixed(1)}%"></i><span>${W.fmtPrice(p, dec)}</span><span>${W.fmtCompact(q)}</span><span>${W.fmtCompact(p * q)}</span></div>`;
    const bestA = asks[asks.length - 1]?.[0], bestB = bids[0]?.[0];
    const spread = bestA && bestB ? bestA - bestB : 0;
    const imb = sumA + sumB ? (sumB / (sumA + sumB)) * 100 : 50;
    host.innerHTML = `<div class="ob-head"><span>Price</span><span>Size</span><span>Total</span></div>` +
      asks.map((x) => row(x[0], x[1], 'ask')).join('') +
      `<div class="ob-mid"><b>${W.fmtPrice(((bestA || 0) + (bestB || 0)) / 2, dec)}</b><small>spread ${W.fmtPrice(spread, dec)} (${bestB ? (spread / bestB * 1e4).toFixed(1) : '—'} bps)</small></div>` +
      bids.map((x) => row(x[0], x[1], 'bid')).join('') +
      `<div class="ob-imb"><div style="width:${imb.toFixed(1)}%"></div><span>Bids ${imb.toFixed(0)}%</span><span>Asks ${(100 - imb).toFixed(0)}%</span></div>`;
  }
  const renderBookSoon = (() => { let last = 0, t; return () => { const now = performance.now(); clearTimeout(t); if (now - last > 120) { last = now; renderBook(); } else t = setTimeout(renderBook, 120); }; })();
  function renderTrades() {
    const host = W.$('#p-trades .body'); if (!host || !W.$('#p-trades').classList.contains('open')) return;
    if (!trades.length) { host.innerHTML = '<div class="empty">Waiting for trades…</div>'; return; }
    const meta = W.data.symbol(bookSym); const dec = meta ? W.decimalsFromTick(meta.tick) : 4;
    const big = [...trades].sort((a, b) => b.p * b.q - a.p * a.q)[Math.floor(trades.length * 0.1)]?.p * [...trades].sort((a, b) => b.p * b.q - a.p * a.q)[Math.floor(trades.length * 0.1)]?.q || Infinity;
    host.innerHTML = `<div class="ob-head"><span>Price</span><span>Size</span><span>Time</span></div>` + trades.map((t) =>
      `<div class="tr-row ${t.sell ? 'down' : 'up'}${t.p * t.q >= big ? ' big' : ''}"><span>${W.fmtPrice(t.p, dec)}</span><span>${W.fmtCompact(t.q)}</span><span>${W.dtf({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(t.t)}</span></div>`).join('');
  }
  const renderTradesSoon = (() => { let t = null; return () => { if (t) return; t = setTimeout(() => { t = null; renderTrades(); }, 200); }; })();

  /* ======================= ALERTS PANEL ======================= */
  function renderAlerts() {
    const host = W.$('#p-alerts .body'); if (!host) return;
    host.innerHTML = '';
    const sym = W.app?.active?.symbol || 'BTCUSDT';
    const t = W.data.tickers.get(sym);
    const price = W.el('input', { type: 'number', step: 'any', value: t ? t.c : '', placeholder: 'Price' });
    const cond = W.el('select', {}, W.el('option', { value: 'cross' }, 'Crossing'), W.el('option', { value: 'above' }, 'Crossing up'), W.el('option', { value: 'below' }, 'Crossing down'));
    const note = W.el('input', { placeholder: 'Note (optional)' });
    const once = W.el('select', {}, W.el('option', { value: '1' }, 'Once'), W.el('option', { value: '0' }, 'Every time'));
    host.append(W.el('div', { class: 'al-form' },
      W.el('div', { class: 'al-sym' }, sym),
      W.el('div', { class: 'row2' }, cond, price),
      W.el('div', { class: 'row2' }, once, note),
      W.el('button', { class: 'btn primary', onclick: () => { if (!price.value) return; W.alerts.add({ symbol: sym, price: +price.value, cond: cond.value, note: note.value, once: once.value === '1' }); } }, 'Create alert'),
      W.el('p', { class: 'hint' }, 'Alerts run in this browser tab and fire on live prices for any pair, even ones not on a chart. Tip: right-click a chart or press Alt+A to set one at the cursor.')));
    const list = W.el('div', { class: 'al-list' });
    if (!alerts.length) list.append(W.el('div', { class: 'empty' }, 'No alerts yet.'));
    for (const a of [...alerts].reverse()) {
      list.append(W.el('div', { class: 'al-row' + (a.active ? '' : ' off') },
        W.el('div', {}, W.el('b', {}, a.symbol), ' ', W.el('span', { class: 'dim' }, a.cond === 'above' || a.cond === 'gt' ? '↑' : a.cond === 'below' || a.cond === 'lt' ? '↓' : '↕'), ' ',
          a.kind === 'ind' ? `${W.intervalLabel(a.interval)} · ${a.label} vs ${a.target.type === 'plot' ? a.target.label : a.target.v}` : a.kind === 'draw' ? `${a.label || 'line'} (${W.fmtPrice(a.price || 0, W.autoDecimals(a.price || 1))})` : W.fmtPrice(a.price, W.autoDecimals(a.price)),
          a.kind === 'ind' ? W.el('div', { class: 'dim small' }, 'needs that chart open') : null,
          a.note ? W.el('div', { class: 'dim small' }, a.note) : null,
          a.lastFired ? W.el('div', { class: 'dim small' }, 'fired ' + W.fmtDateTime(a.lastFired / 1000)) : null),
        W.el('span', { class: 'al-actions' },
          W.el('button', { title: a.active ? 'Pause' : 'Re-arm', html: W.icon(a.active ? 'pause' : 'play'), onclick: () => W.alerts.toggle(a.id) }),
          W.el('button', { title: 'Delete', html: W.icon('trash'), onclick: () => W.alerts.remove(a.id) }))));
    }
    host.append(list);
    if (log.length) host.append(W.el('div', { class: 'al-log' }, W.el('h4', {}, 'Recent'), ...log.slice(0, 8).map((l) => W.el('div', { class: 'small dim' }, W.dtf({ hour: '2-digit', minute: '2-digit', hour12: false }).format(l.t) + ' · ' + l.msg))));
  }

  /* ======================= SCREENER ======================= */
  let scr = W.store.get('screener', { quote: 'USDT', sort: 'q', dir: -1, q: '', minVol: 1e6 });
  function renderScreener() {
    const host = W.$('#p-screener .body'); if (!host || !W.$('#p-screener').classList.contains('open')) return;
    if (!host.dataset.built) {
      host.dataset.built = '1';
      const qsel = W.el('select', { onchange: (e) => { scr.quote = e.target.value; saveScr(); } }, ...['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'BNB', 'EUR', 'TRY'].map((q) => W.el('option', { value: q, selected: q === scr.quote }, q)));
      const vsel = W.el('select', { onchange: (e) => { scr.minVol = +e.target.value; saveScr(); } }, ...[[0, 'Any vol'], [1e5, '> 100K'], [1e6, '> 1M'], [1e7, '> 10M'], [1e8, '> 100M']].map(([v, l]) => W.el('option', { value: v, selected: v === scr.minVol }, l)));
      const filt = W.el('input', { placeholder: 'Filter…', value: scr.q, oninput: (e) => { scr.q = e.target.value.toUpperCase(); saveScr(); } });
      host.append(W.el('div', { class: 'scr-ctl' }, qsel, vsel, filt), W.el('div', { class: 'scr-table' }));
    }
    const T = W.data.tickers;
    let rows = W.data.symbols.filter((s) => s.q === scr.quote && s.st === 'TRADING' && T.has(s.s));
    rows = rows.map((s) => { const t = T.get(s.s); return { s: s.s, b: s.b, c: t.c, chg: t.chg, q: t.q, rng: t.l ? (t.h / t.l - 1) * 100 : 0, pos: t.h > t.l ? (t.c - t.l) / (t.h - t.l) * 100 : 50 }; })
      .filter((r) => r.q >= scr.minVol && (!scr.q || r.s.includes(scr.q)));
    rows.sort((a, b) => ((a[scr.sort] > b[scr.sort]) ? 1 : -1) * scr.dir);
    const head = [['b', 'Pair'], ['c', 'Price'], ['chg', '24h'], ['q', 'Vol'], ['rng', 'Range'], ['pos', 'Pos']];
    const tbl = W.$('.scr-table', host);
    tbl.innerHTML = `<div class="scr-row head">${head.map(([k, l]) => `<span data-k="${k}" class="${scr.sort === k ? 'on' : ''}">${l}${scr.sort === k ? (scr.dir > 0 ? ' ▲' : ' ▼') : ''}</span>`).join('')}</div>` +
      rows.slice(0, 300).map((r) => `<div class="scr-row" data-s="${r.s}"><span><b>${r.b}</b></span><span>${W.fmtPrice(r.c, W.autoDecimals(r.c))}</span><span class="${r.chg >= 0 ? 'up' : 'down'}">${W.fmtPct(r.chg)}</span><span>${W.fmtCompact(r.q)}</span><span>${r.rng.toFixed(1)}%</span><span><i class="posbar"><i style="left:${r.pos.toFixed(0)}%"></i></i></span></div>`).join('') +
      `<div class="scr-foot">${rows.length} pairs</div>`;
  }
  const saveScr = () => { W.store.set('screener', scr); renderScreener(); };
  const renderScreenerSoon = (() => { let t = null; return () => { if (t) return; t = setTimeout(() => { t = null; renderScreener(); }, 1500); }; })();

  /* ======================= DATA WINDOW ======================= */
  let dwLast = null;
  function renderDataWindow(ev) {
    if (ev) dwLast = ev;
    const host = W.$('#p-data .body'); if (!host || !W.$('#p-data').classList.contains('open')) return;
    const w = dwLast?.w || W.app?.active; if (!w) return;
    const i = w.hoverIdx >= 0 ? w.hoverIdx : w.bars.length - 1, b = w.bars[i];
    if (!b) { host.innerHTML = '<div class="empty">Move the crosshair over a chart</div>'; return; }
    const f = (v) => w.fmtAxis(v);
    const rows = [['Symbol', w.symbolName()], ['Interval', W.intervalLabel(w.interval)], ['Date', W.fmtDateTime(b.time, w.iv.sec < 60)],
      ['Open', f(b.open)], ['High', f(b.high)], ['Low', f(b.low)], ['Close', f(b.close)], ['Change', W.fmtPct(w.bars[i - 1] ? (b.close / w.bars[i - 1].close - 1) * 100 : 0)],
      ['Range', W.fmtPct((b.high / b.low - 1) * 100)]];
    if (!w.synthetic) rows.push(['Volume', W.fmtCompact(b.volume)], ['Quote vol', '$' + W.fmtCompact(b.quoteVolume)], ['Buy share', b.volume ? (b.takerBuy / b.volume * 100).toFixed(1) + '%' : '—'], ['Trades', b.trades ?? '—']);
    let html = '<div class="dw">' + rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('') + '</div>';
    for (const ind of w.indicators) {
      const def = W.indicators.byId.get(ind.id); if (!ind.out || !def.plots.length) continue;
      html += `<div class="dw-h">${def.short}</div><div class="dw">` + def.plots.map((pl) => {
        const sh = pl.shiftKey ? ind.out.shifts?.[pl.shiftKey] || 0 : 0; const v = ind.out[pl.key]?.[i - sh];
        return `<div><span style="color:${ind.style.plots[pl.key].color}">${pl.title}</span><b>${v == null ? '—' : def.pane === 'overlay' ? f(v) : def.fmt ? def.fmt(v) : (Math.abs(v) >= 1e4 ? W.fmtCompact(v) : v.toFixed(Math.abs(v) < 10 ? 4 : 2))}</b></div>`;
      }).join('') + '</div>';
    }
    host.innerHTML = html;
  }
  const renderDataWindowSoon = W.rafThrottle(renderDataWindow);

  /* ======================= LIQUIDATIONS FEED (real exchange liquidations) ======================= */
  let liqFilter = Object.assign({ min: 0, mine: false, q: '', mode: 'feed' }, W.store.get('liqFilter2', {}));
  const saveLF = () => W.store.set('liqFilter2', liqFilter);
  const coinName = (s) => s.replace(/USDT$|USDC$/, '').replace(/^1000+|^1M/, '');
  function renderLiqFeed() {
    const host = W.$('#p-liqs .body'); if (!host || !W.$('#p-liqs').classList.contains('open')) return;
    if (!host.dataset.built) {
      host.dataset.built = '1';
      const q = W.el('input', { class: 'liq-q', placeholder: 'Filter coin (e.g. FET)', value: liqFilter.q, spellcheck: 'false' });
      q.addEventListener('input', () => { liqFilter.q = q.value.trim().toUpperCase(); saveLF(); renderLiqFeed(); });
      q.addEventListener('keydown', (e) => e.stopPropagation());
      const mode = W.el('div', { class: 'seg liq-mode' }, ...[['feed', 'Feed'], ['coins', 'By coin']].map(([v, l]) => W.el('button', { class: liqFilter.mode === v ? 'on' : '', onclick: (e) => { liqFilter.mode = v; saveLF(); W.$$('button', mode).forEach((x) => x.classList.toggle('on', x === e.currentTarget)); renderLiqFeed(); } }, l)));
      host.append(W.el('div', { class: 'liq-tot' }),
        W.el('div', { class: 'liq-ctl' }, q,
          W.el('select', { onchange: (e) => { liqFilter.min = +e.target.value; saveLF(); renderLiqFeed(); } }, ...[[0, 'All sizes'], [1000, '> $1K'], [10000, '> $10K'], [100000, '> $100K'], [1e6, '> $1M']].map(([v, l]) => W.el('option', { value: v, selected: v === liqFilter.min }, l))),
          mode,
          W.el('label', { class: 'chk' }, W.el('input', { type: 'checkbox', checked: liqFilter.mine, onchange: (e) => { liqFilter.mine = e.target.checked; saveLF(); renderLiqFeed(); } }), W.el('span', {}, 'Active chart pair only'))),
        W.el('div', { class: 'liq-list' }));
    }
    const T = W.futures.liqTotals, mins = Math.max(1, (Date.now() - T.since) / 60000);
    W.$('.liq-tot', host).innerHTML = `<div><span>Longs liquidated</span><b class="down">$${W.fmtCompact(T.long)}</b></div><div><span>Shorts liquidated</span><b class="up">$${W.fmtCompact(T.short)}</b></div><small>all pairs · since you opened Wick (${mins.toFixed(0)} min) · Binance futures · ${W.futures.bySym.size} coins so far</small>`;
    const active = W.app?.active && W.futures.perpForSync(W.app.active.symbol);
    const match = (s) => (!liqFilter.mine || (active && s === active.perp)) && (!liqFilter.q || coinName(s).startsWith(liqFilter.q) || s.startsWith(liqFilter.q));
    const list = W.$('.liq-list', host);
    if (liqFilter.mode === 'coins') {
      const rows = [...W.futures.bySym.values()].filter((x) => match(x.s) && x.long + x.short >= liqFilter.min).sort((a, b) => (b.long + b.short) - (a.long + a.short)).slice(0, 200);
      list.innerHTML = rows.length ? `<div class="liq-row head coins"><span>Coin</span><span>Longs</span><span>Shorts</span><span>Total</span><span>#</span></div>` + rows.map((x) =>
        `<div class="liq-row coins" data-s="${x.s}"><span>${coinName(x.s)}</span><span class="down">$${W.fmtCompact(x.long)}</span><span class="up">$${W.fmtCompact(x.short)}</span><span>$${W.fmtCompact(x.long + x.short)}</span><span>${x.n}</span></div>`).join('')
        : `<div class="empty">${liqFilter.q ? 'No liquidations for ' + liqFilter.q + ' since you opened Wick yet. They appear the moment one happens.' : 'Waiting for liquidations…'}</div>`;
      return;
    }
    const rows = [];
    for (const l of W.futures.liqs) { if (l.usd >= liqFilter.min && match(l.s)) { rows.push(l); if (rows.length >= 200) break; } }
    list.innerHTML = rows.length ? rows.map((l) => `<div class="liq-row ${l.side === 'long' ? 'down' : 'up'}${l.usd >= 100000 ? ' big' : ''}" data-s="${l.s}"><span>${coinName(l.s)}</span><span>${l.side === 'long' ? 'Long' : 'Short'}</span><span>$${W.fmtCompact(l.usd)}</span><span>${W.fmtPrice(l.p, W.autoDecimals(l.p))}</span><span>${W.dtf({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(l.t)}</span></div>`).join('')
      : `<div class="empty">${liqFilter.q || liqFilter.mine ? 'No liquidations for this coin since you opened Wick yet. They show up live the moment one happens (exchanges don’t publish liquidation history).' : 'Waiting for liquidations… (needs access to Binance futures from your network)'}</div>`;
  }
  const renderLiqSoon = (() => { let t = null; return () => { if (t) return; t = setTimeout(() => { t = null; renderLiqFeed(); }, 300); }; })();

  /* ======================= panel shell ======================= */
  const PANELS = [
    { id: 'watch', icon: 'list', title: 'Watchlist', render: () => renderWatch(true) },
    { id: 'book', icon: 'book', title: 'Order book', render: renderBook },
    { id: 'trades', icon: 'bolt', title: 'Live trades', render: renderTrades },
    { id: 'liqs', icon: 'flame', title: 'Liquidations', render: renderLiqFeed },
    { id: 'alerts', icon: 'bell', title: 'Alerts', render: renderAlerts },
    { id: 'data', icon: 'data', title: 'Data window', render: () => renderDataWindow() },
    { id: 'screener', icon: 'filter', title: 'Screener', render: renderScreener, wide: true },
  ];
  W.panels = {
    init() {
      const rail = W.$('#rail'), side = W.$('#side');
      const openId = W.store.get('panel', 'watch');
      for (const p of PANELS) {
        rail.append(W.el('button', { class: 'rail-btn', 'data-p': p.id, title: p.title, html: W.icon(p.icon), onclick: () => W.panels.toggle(p.id) }));
        side.append(W.el('section', { class: 'panel', id: 'p-' + p.id },
          W.el('header', {}, W.el('h3', {}, p.title), W.el('span', { class: 'sub' }),
            p.id === 'book' ? W.el('select', { class: 'grp', title: 'Group price levels', onchange: (e) => { bookGroup = +e.target.value; renderBook(); } }, W.el('option', { value: 0 }, 'Raw')) : null,
            p.id === 'watch' ? W.el('select', { class: 'wl-pick', title: 'Switch watchlist', onchange: (e) => W.watchlist.switchTo(e.target.value) }) : null,
            p.id === 'watch' ? W.el('button', { class: 'wl-more', title: 'Watchlist options', html: W.icon('dots'), onclick: (e) => W.app.watchlistMenu(e.currentTarget) }) : null,
            p.id === 'watch' ? W.el('span', { class: 'wl-sort' }, ...[['sym', 'A-Z'], ['chg', '%'], ['vol', 'Vol']].map(([k, l]) => W.el('button', { onclick: () => { watchSort = watchSort?.k === k ? (watchSort.d === -1 ? { k, d: 1 } : null) : { k, d: -1 }; W.store.set('watchSort', watchSort); renderWatch(true); } }, l))) : null),
          W.el('div', { class: 'body' })));
      }
      renderWatchHeader();
      W.$('#p-liqs .body').addEventListener('click', (e) => {
        const r = e.target.closest('.liq-row[data-s]'); if (!r) return;
        const perp = r.dataset.s, base = coinName(perp) + 'USDT', spot = W.data.symbol(perp) ? perp : W.data.symbol(base) ? base : null;
        if (spot) { W.app.setView('chart'); W.app.loadSymbol(spot); }
      });
      W.bus.on('liquidation', renderLiqSoon);
      W.bus.on('crosshair', renderDataWindowSoon);
      W.bus.on('bar-update', () => { if (W.$('#p-data').classList.contains('open')) renderDataWindowSoon(); });
      W.$('#p-screener .body').addEventListener('click', (e) => {
        const h = e.target.closest('.scr-row.head span');
        if (h) { const k = h.dataset.k; scr.dir = scr.sort === k ? -scr.dir : -1; scr.sort = k; saveScr(); return; }
        const r = e.target.closest('.scr-row[data-s]'); if (r) W.app.loadSymbol(r.dataset.s);
      });
      if (openId) this.toggle(openId, true);
      W.bus.on('tickers', () => { renderWatchSoon(); renderScreenerSoon(); });
      W.bus.on('tradfi-quotes', () => renderWatchSoon());
      W.bus.on('alerts-changed', () => { renderAlerts(); W.app.charts.forEach((c) => c.refreshAlertLines()); });
      W.bus.on('active-changed', (w) => { bindMarket(w.symbol); renderWatch(false); if (W.$('#p-alerts').classList.contains('open')) renderAlerts(); this.updateGroups(w.symbol); });
    },
    updateGroups(sym) {
      const sel = W.$('#p-book .grp'); if (!sel) return;
      const meta = W.data.symbol(sym); const tick = meta ? meta.tick : 0.01;
      sel.innerHTML = '';
      [0, 10, 100, 1000, 10000].forEach((m) => sel.append(W.el('option', { value: m ? tick * m : 0 }, m ? W.fmtPrice(tick * m, W.decimalsFromTick(tick * m)) : 'Raw')));
      bookGroup = 0;
    },
    toggle(id, force) {
      const side = W.$('#side');
      const panel = W.$('#p-' + id);
      const isOpen = panel.classList.contains('open');
      const open = force ?? !isOpen;
      W.$$('.panel', side).forEach((p) => p.classList.remove('open'));
      W.$$('.rail-btn').forEach((b) => b.classList.toggle('on', open && b.dataset.p === id));
      document.body.classList.toggle('side-open', open);
      document.body.classList.toggle('side-wide', open && !!PANELS.find((p) => p.id === id).wide);
      if (open) { panel.classList.add('open'); PANELS.find((p) => p.id === id).render(); }
      W.store.set('panel', open ? id : null);
    },
    refreshWatch: () => renderWatch(true),
  };
})();
