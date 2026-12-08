/* Wick — Market overview: key stats, dominance/total mini-charts, market-cap heatmap, movers */
'use strict';

(() => {
  const LW = window.LightweightCharts;
  let built = false, root, timer = null, minis = [];
  const MINI = ['BTC.D', 'USDT.D', 'ETH.D', 'TOTAL', 'TOTAL2', 'TOTAL3', 'OTHERS.D', 'ALT.D'];
  let miniIv = W.store.get('marketIv', '1d');

  /* ---------- squarified treemap ---------- */
  function squarify(items, x, y, w, h) {
    const out = []; const total = items.reduce((a, b) => a + b.v, 0); if (!total) return out;
    const scale = (w * h) / total;
    let rest = items.map((it) => ({ ...it, a: it.v * scale }));
    while (rest.length) {
      const short = Math.min(w, h); let row = [], best = Infinity;
      for (let i = 0; i < rest.length; i++) {
        const cand = rest.slice(0, i + 1), s = cand.reduce((a, b) => a + b.a, 0);
        const worst = Math.max(...cand.map((c) => Math.max((short * short * c.a) / (s * s), (s * s) / (short * short * c.a))));
        if (worst > best) break; best = worst; row = cand;
      }
      const s = row.reduce((a, b) => a + b.a, 0), thick = s / short;
      let off = 0;
      for (const r of row) {
        const len = r.a / thick;
        if (w >= h) out.push({ ...r, x, y: y + off, w: thick, h: len }); else out.push({ ...r, x: x + off, y, w: len, h: thick });
        off += len;
      }
      if (w >= h) { x += thick; w -= thick; } else { y += thick; h -= thick; }
      rest = rest.slice(row.length);
    }
    return out;
  }
  const chgColor = (c) => {
    const a = W.clamp(Math.abs(c) / 8, 0.12, 1);
    return c >= 0 ? `rgba(34,195,154,${0.25 + a * 0.6})` : `rgba(240,80,110,${0.25 + a * 0.6})`;
  };

  async function renderTreemap() {
    const host = W.$('.mk-tree', root); if (!host) return;
    await W.indices.loadRef().catch(() => null);
    const items = W.indices.universeNow().filter((c) => !c.stable).slice(0, 40).map((c) => ({ b: c.b, v: c.cap, chg: c.chg, onBinance: c.onBinance }));
    host.innerHTML = '';
    if (!items.length) { host.append(W.el('div', { class: 'empty' }, 'Market data unavailable')); return; }
    const W0 = host.clientWidth, H0 = host.clientHeight;
    for (const r of squarify(items, 0, 0, W0, H0)) {
      const big = r.w > 70 && r.h > 44;
      const known = r.chg != null;
      host.append(W.el('button', { class: 'tm' + (known ? '' : ' na'), style: { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px', background: known ? chgColor(r.chg) : 'var(--panel-3)', fontSize: W.clamp(Math.sqrt(r.w * r.h) / 7, 9, 22) + 'px' },
        title: `${r.b} · ${known ? W.fmtPct(r.chg) : 'not on Binance (no live price)'} · mcap $${W.fmtCompact(r.v)}`, onclick: () => { if (!r.onBinance) return W.toast(r.b + ' is not listed on Binance spot'); W.app.setView('chart'); W.app.loadSymbol(r.b + 'USDT'); } },
        r.w > 28 && r.h > 18 ? W.el('b', {}, r.b) : null, big ? W.el('span', {}, known ? W.fmtPct(r.chg) : 'n/a') : null, big && r.h > 70 ? W.el('small', {}, '$' + W.fmtCompact(r.v)) : null));
    }
  }

  async function renderStats() {
    const host = W.$('.mk-stats', root);
    const q = (s) => W.indexQuote(s);
    let fng = W.store.get('fng');
    if (!fng || Date.now() - fng.at > 3600e3) {
      try { const j = await (await fetch('https://api.alternative.me/fng/?limit=2')).json(); fng = { at: Date.now(), v: +j.data[0].value, label: j.data[0].value_classification, prev: +j.data[1]?.value }; W.store.set('fng', fng); } catch { /* */ }
    }
    const tot = q('TOTAL'), btcd = q('BTC.D'), usdtd = q('USDT.D'), ethd = q('ETH.D'), altd = q('ALT.D');
    let vol = 0; for (const [s, t] of W.data.tickers) if (s.endsWith('USDT')) vol += t.q;
    const lt = W.futures.liqTotals;
    const tile = (label, val, sub, cls = '') => W.el('div', { class: 'mk-tile ' + cls }, W.el('span', {}, label), W.el('b', {}, val), sub ? W.el('small', { html: sub }) : null);
    const d = (x, pp) => x == null ? '' : `<i class="${x.chg >= 0 ? 'up' : 'down'}">${pp ? (x.chg >= 0 ? '+' : '') + x.chg.toFixed(2) + ' pp' : W.fmtPct(x.chg)}</i> 24h`;
    host.innerHTML = '';
    host.append(
      tile('Total market cap', tot ? '$' + W.fmtCompact(tot.c) : '—', d(tot)),
      tile('BTC dominance', btcd ? btcd.c.toFixed(2) + '%' : '—', d(btcd, true)),
      tile('ETH dominance', ethd ? ethd.c.toFixed(2) + '%' : '—', d(ethd, true)),
      tile('USDT dominance', usdtd ? usdtd.c.toFixed(2) + '%' : '—', d(usdtd, true)),
      tile('Altcoin dominance', altd ? altd.c.toFixed(2) + '%' : '—', d(altd, true)),
      tile('Binance spot volume 24h', '$' + W.fmtCompact(vol), 'USDT pairs'),
      fng ? W.el('div', { class: 'mk-tile fng' }, W.el('span', {}, 'Fear & Greed'), W.el('b', {}, String(fng.v)), W.el('small', {}, fng.label + (fng.prev ? ` · yesterday ${fng.prev}` : '')),
        W.el('div', { class: 'fng-bar' }, W.el('i', { style: { left: fng.v + '%' } }))) : tile('Fear & Greed', '—', 'unavailable'),
      tile('Liquidated (session)', '$' + W.fmtCompact(lt.long + lt.short),`<i class="down">L $${W.fmtCompact(lt.long)}</i> · <i class="up">S $${W.fmtCompact(lt.short)}</i>`),
    );
  }

  function renderMovers() {
    const host = W.$('.mk-movers', root);
    const T = W.data.tickers;
    const rows = W.data.symbols.filter((s) => s.q === 'USDT' && s.st === 'TRADING' && T.get(s.s)?.q > 5e6).map((s) => ({ s: s.s, b: s.b, ...T.get(s.s) }));
    const g = [...rows].sort((a, b) => b.chg - a.chg).slice(0, 8), l = [...rows].sort((a, b) => a.chg - b.chg).slice(0, 8), v = [...rows].sort((a, b) => b.q - a.q).slice(0, 8);
    const list = (title, arr, key) => W.el('div', { class: 'mk-list' }, W.el('h4', {}, title), ...arr.map((r) => W.el('button', { class: 'mk-row', onclick: () => { W.app.setView('chart'); W.app.loadSymbol(r.s); } },
      W.el('b', {}, r.b), W.el('span', {}, W.fmtPrice(r.c, W.autoDecimals(r.c))), key === 'q' ? W.el('span', { class: 'dim' }, '$' + W.fmtCompact(r.q)) : W.el('span', { class: r.chg >= 0 ? 'up' : 'down' }, W.fmtPct(r.chg)))));
    host.innerHTML = '';
    host.append(list('Top gainers', g), list('Top losers', l), list('Most traded', v, 'q'));
  }

  async function renderMinis() {
    const grid = W.$('.mk-minis', root);
    minis.forEach((m) => m.chart.remove()); minis = []; grid.innerHTML = '';
    for (const sym of MINI) {
      const meta = W.indices.meta(sym);
      const head = W.el('div', { class: 'mini-h' }, W.el('b', {}, sym), W.el('span', { class: 'dim' }, meta.desc), W.el('span', { class: 'mini-v' }));
      const host = W.el('div', { class: 'mini-c' });
      const card = W.el('button', { class: 'mini', title: 'Open ' + sym + ' on the chart', onclick: () => { W.app.setView('chart'); W.app.loadSymbol(sym); } }, head, host);
      grid.append(card);
      const chart = LW.createChart(host, { autoSize: true, handleScroll: false, handleScale: false,
        layout: { background: { type: 'solid', color: 'transparent' }, textColor: W.cssVar('--text-faint'), fontFamily: W.FONT, fontSize: 10, attributionLogo: false },
        grid: { vertLines: { visible: false }, horzLines: { color: W.cssVar('--grid') } }, rightPriceScale: { borderVisible: false }, timeScale: { borderVisible: false },
        crosshair: { vertLine: { visible: false }, horzLine: { visible: false } }, localization: { priceFormatter: (p) => meta.kind === 'cap' ? W.fmtCompact(p) : p.toFixed(2) } });
      const acc = W.cssVar('--accent');
      const s = chart.addSeries(LW.AreaSeries, { lineColor: acc, topColor: acc + '44', bottomColor: acc + '00', lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      minis.push({ chart, s, sym, head });
    }
    for (const m of minis) {
      try {
        const { bars } = await W.data.loadBars(m.sym, miniIv, null, 365);
        if (!m.chart) continue;
        const data = bars.map((b) => ({ time: b.time, value: b.close }));
        const up = data.length > 1 && data[data.length - 1].value >= data[0].value;
        const col = up ? W.cssVar('--up') : W.cssVar('--down');
        m.s.applyOptions({ lineColor: col, topColor: col + '40', bottomColor: col + '00' });
        m.s.setData(data); m.chart.timeScale().fitContent();
        const meta = W.indices.meta(m.sym), last = data[data.length - 1]?.value, first = data[0]?.value;
        W.$('.mini-v', m.head).innerHTML = last == null ? '' : `${meta.kind === 'cap' ? '$' + W.fmtCompact(last) : last.toFixed(2) + '%'} <i class="${up ? 'up' : 'down'}">${meta.kind === 'pct' ? (last - first >= 0 ? '+' : '') + (last - first).toFixed(2) + 'pp' : W.fmtPct((last / first - 1) * 100)}</i>`;
      } catch { W.$('.mini-v', m.head).textContent = 'unavailable'; }
    }
  }

  function build() {
    built = true;
    root = W.$('#view-market');
    const ivs = W.el('div', { class: 'seg' }, ...[['4h', '4h'], ['1d', '1D'], ['1w', '1W']].map(([v, l]) => W.el('button', { class: v === miniIv ? 'on' : '', onclick: (e) => { miniIv = v; W.store.set('marketIv', v); W.$$('button', ivs).forEach((b) => b.classList.toggle('on', b === e.currentTarget)); renderMinis(); } }, l)));
    root.append(
      W.el('div', { class: 'mk-stats' }),
      W.el('div', { class: 'mk-sec' }, W.el('div', { class: 'mk-h' }, W.el('h3', {}, 'Dominance & total market cap'), ivs, W.el('span', { class: 'dim small' }, 'TradingView-style: top 125 coins, re-ranked live. Right-click an index chart → Match TradingView to lock it to their exact value.')), W.el('div', { class: 'mk-minis' })),
      W.el('div', { class: 'mk-sec' }, W.el('div', { class: 'mk-h' }, W.el('h3', {}, 'Market cap heatmap'), W.el('span', { class: 'dim small' }, 'size = market cap · colour = 24h change')), W.el('div', { class: 'mk-tree' })),
      W.el('div', { class: 'mk-sec' }, W.el('div', { class: 'mk-h' }, W.el('h3', {}, 'Movers')), W.el('div', { class: 'mk-movers' })));
    new ResizeObserver(W.debounce(() => { if (W.app.view === 'market') renderTreemap(); }, 150)).observe(W.$('.mk-tree', root));
  }

  W.market = {
    show() {
      if (!built) build();
      renderStats(); renderMovers(); renderMinis(); setTimeout(renderTreemap, 30);
      clearInterval(timer);
      timer = setInterval(() => { if (W.app.view !== 'market') return; renderStats(); renderMovers(); renderTreemap(); }, 5000);
    },
    hide() { clearInterval(timer); },
  };
})();
