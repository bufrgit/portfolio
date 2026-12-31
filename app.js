/* Portfolio – Oberfläche. Alle Daten bleiben im Browser (localStorage). */
(function () {
  'use strict';
  const C = window.Core;
  const KEY = 'pf.v1';
  const DEFAULTS = {
    defaultAmount: 100, priceStep: 50, defaultLoc: 'BSDEX', sellLoc: 'Bitpanda',
    feeRates: { BSDEX: 0.35, Bitpanda: 0, Kraken: 0, Coinomi: 0 },
    coinomiBalance: null, coinomiBalanceDate: null
  };

  // ---------- Zustand ----------
  let S = load();
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY)) || {};
      s.txs = s.txs || [];
      s.settings = Object.assign({}, DEFAULTS, s.settings || {});
      s.settings.feeRates = Object.assign({}, DEFAULTS.feeRates, s.settings.feeRates || {});
      return s;
    } catch (e) { return { txs: [], settings: Object.assign({}, DEFAULTS) }; }
  }
  function save() { localStorage.setItem(KEY, JSON.stringify(S)); }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // ---------- Format ----------
  const fEur = (v, d = 2) => v === null || v === undefined || !isFinite(v) ? '–' : v.toLocaleString('de-DE', { style: 'currency', currency: 'EUR', minimumFractionDigits: d, maximumFractionDigits: d });
  const fBtc = v => (v || 0).toLocaleString('de-DE', { minimumFractionDigits: 8, maximumFractionDigits: 8 });
  const fBtcS = v => (v || 0).toLocaleString('de-DE', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  const fPct = v => !isFinite(v) ? '–' : (v >= 0 ? '+' : '') + v.toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' %';
  const fDate = iso => new Date(iso).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const sign = v => v >= 0 ? 'pos' : 'neg';
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const parseNum = s => { s = String(s).trim().replace(/\s/g, ''); if (/,/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); return parseFloat(s); };
  const localDT = d => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 6e4); return z.toISOString().slice(0, 16); };

  function toast(msg, ms) {
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t); setTimeout(() => t.remove(), ms || 2800);
  }

  // ---------- Kurs ----------
  let price = S.lastPrice || null, priceTime = S.lastPriceTime || null;
  async function fetchJSON(url) { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); return r.json(); }
  async function fetchPrice() {
    const sources = [
      async () => (await fetchJSON('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=eur')).bitcoin.eur,
      async () => parseFloat((await fetchJSON('https://api.coinbase.com/v2/prices/BTC-EUR/spot')).data.amount),
      async () => { const j = await fetchJSON('https://api.kraken.com/0/public/Ticker?pair=XBTEUR'); return parseFloat(Object.values(j.result)[0].c[0]); }
    ];
    for (const s of sources) {
      try { const p = await s(); if (p > 0) { price = p; priceTime = Date.now(); S.lastPrice = p; S.lastPriceTime = priceTime; save(); renderHeader(); return p; } } catch (e) { /* nächste Quelle */ }
    }
    return null;
  }
  function renderHeader() {
    const el = document.getElementById('hdrPrice');
    if (!price) { el.textContent = 'Kurs lädt…'; return; }
    const age = (Date.now() - priceTime) / 6e4;
    el.innerHTML = fEur(price, 0) + '<br><span class="sm">' + (age < 2 ? 'live' : 'vor ' + Math.round(age) + ' min') + '</span>';
  }

  // USD→EUR (EZB-Kurse über frankfurter.app) für Kraken-Zugänge ohne EUR-Gegenbuchung
  async function resolveFx(txs) {
    const need = txs.filter(t => (t.eur === undefined || t.eur === null) && t.usd !== undefined);
    if (!need.length) return 0;
    const dates = need.map(t => t.date.slice(0, 10)).sort();
    let rates = null;
    for (const host of ['https://api.frankfurter.dev/v1/', 'https://api.frankfurter.app/']) {
      try { rates = (await fetchJSON(host + dates[0] + '..' + dates[dates.length - 1] + '?from=USD&to=EUR')).rates; break; } catch (e) { /* weiter */ }
    }
    const keys = rates ? Object.keys(rates).sort() : [];
    need.forEach(t => {
      const d = t.date.slice(0, 10);
      let r = null;
      for (let i = keys.length - 1; i >= 0; i--) if (keys[i] <= d) { r = rates[keys[i]].EUR; break; }
      if (r === null && keys.length) r = rates[keys[0]].EUR;
      if (r === null) { r = 0.92; t.eurEstimated = true; }
      t.eur = t.usd * r; t.fx = r;
    });
    return need.length;
  }

  // ---------- Historische Kurse (für den Chart) ----------
  const HKEY = 'pf.hist';
  let hist = null; // [[ms, preis], ...] aufsteigend
  try { hist = JSON.parse(localStorage.getItem(HKEY)); } catch (e) { hist = null; }
  let histLoading = false;
  async function loadHistory(force) {
    if (histLoading) return;
    if (!force && hist && hist.fetched && Date.now() - hist.fetched < 6 * 36e5) return;
    histLoading = true;
    const pts = {};
    const add = (ms, p) => { if (p > 0) pts[ms] = p; };
    try { // Kraken: wöchentlich (bis ~13 Jahre) und täglich (~2 Jahre)
      for (const iv of [10080, 1440, 60]) {
        const j = await fetchJSON('https://api.kraken.com/0/public/OHLC?pair=XBTEUR&interval=' + iv);
        Object.values(j.result).forEach(v => { if (Array.isArray(v)) v.forEach(c => add(c[0] * 1000, parseFloat(c[4]))); });
      }
    } catch (e) { /* Ersatzquelle */ }
    if (Object.keys(pts).length < 30) {
      try { (await fetchJSON('https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=eur&days=365&interval=daily')).prices.forEach(p => add(p[0], p[1])); } catch (e) { /* weiter */ }
    }
    if (Object.keys(pts).length < 30) {
      try { (await fetchJSON('https://api.exchange.coinbase.com/products/BTC-EUR/candles?granularity=86400')).forEach(c => add(c[0] * 1000, c[4])); } catch (e) { /* weiter */ }
    }
    if (Object.keys(pts).length >= 30 && Object.keys(pts).map(Number).filter(t => t > Date.now() - 864e5).length < 6) {
      try { (await fetchJSON('https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=eur&days=1')).prices.forEach(p => add(p[0], p[1])); } catch (e) { /* weiter */ }
    }
    const arr = Object.keys(pts).map(Number).sort((a, b) => a - b).map(t => [t, pts[t]]);
    if (arr.length >= 30) { hist = { fetched: Date.now(), p: arr }; try { localStorage.setItem(HKEY, JSON.stringify(hist)); } catch (e) { /* voll */ } }
    histLoading = false;
    if (view === 'overview' || (view === 'history' && detailId)) render();
  }

  // ---------- Chart ----------
  let chartRange = '1J', chartMode = S.settings.overviewMode === 'gesamt' ? 'gesamt' : 'bestand';
  const RANGES = { '24h': 1, '1M': 31, '1J': 366, '5J': 1827, 'Alle': 1e5 };
  const COL_VAL = 'var(--c-val)', COL_INV = 'var(--c-inv)';
  function chartSeries() {
    if (!hist || !hist.p || !R.timeline.length) return null;
    const tl = R.timeline, P = hist.p;
    const days = RANGES[chartRange];
    const end = Date.now();
    let start = Math.max(end - days * 864e5, tl[0].t, P[0][0]);
    const span = end - start;
    const step = chartRange === '24h' ? 36e5 / 4 : span > 2 * 365 * 864e5 ? 7 * 864e5 : 864e5;
    const out = [];
    let i = 0, j = 0;
    for (let t = start; t <= end + 1; t += step) {
      while (i + 1 < tl.length && tl[i + 1].t <= t) i++;
      while (j + 1 < P.length && P[j + 1][0] <= t) j++;
      if (tl[i].t > t) continue;
      const p = P[j][1];
      out.push({ t, v: tl[i].btc * p, c: tl[i].cost, btc: tl[i].btc, p, inv: tl[i].inv, proc: tl[i].proc });
    }
    if (price) { const last = tl[tl.length - 1]; out.push({ t: end, v: last.btc * price, c: last.cost, btc: last.btc, p: price, inv: last.inv, proc: last.proc }); }
    if (chartMode === 'gesamt') out.forEach(d => { d.hv = d.v; d.v += d.proc || 0; d.c = d.inv || 0; });
    return out.length > 1 ? out : null;
  }
  const fK = v => Math.abs(v) >= 1000 ? (v / 1000).toLocaleString('de-DE', { maximumFractionDigits: 0 }) + ' T€' : Math.round(v) + ' €';
  function vChart() {
    const G = chartMode === 'gesamt', LV = G ? 'Gesamtwert' : 'Depotwert', LC = G ? 'Investiert' : 'Investiert (Einstand)';
    const ranges = Object.keys(RANGES).map(r => `<button class="${r === chartRange ? 'on' : ''}" onclick="APP.range('${r}')">${r}</button>`).join('');
    const s = chartSeries();
    let body;
    if (!s) body = `<div class="mut sm" style="padding:30px 0;text-align:center">${histLoading || !hist ? 'Kursverlauf wird geladen…' : 'Keine Kursdaten verfügbar'}</div>`;
    else {
      const W = Math.max(280, Math.min(616, window.innerWidth) - 52), H = 210, pl = 2, pr = 2, pt = 8, pb = 22;
      const t0 = s[0].t, t1 = s[s.length - 1].t;
      const hiV = Math.max(...s.map(d => Math.max(d.v, d.c))), loV = Math.min(...s.map(d => Math.min(d.v, d.c)));
      const pad = (hiV - loV) * 0.08 || hiV * 0.02;
      const maxY = hiV + pad, minY = Math.max(0, loV - pad);
      const x = t => pl + (t - t0) / (t1 - t0 || 1) * (W - pl - pr);
      const y = v => pt + (1 - (v - minY) / (maxY - minY || 1)) * (H - pt - pb);
      const path = k => s.map((d, i) => (i ? 'L' : 'M') + x(d.t).toFixed(1) + ',' + y(d[k]).toFixed(1)).join('');
      const ticks = [0.25, 0.5, 0.75].map(f => minY + (maxY - minY) * f);
      const grid = ticks.map(v => `<line x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(--line)" stroke-width="1"/><text x="${W - 2}" y="${y(v) - 4}" text-anchor="end" style="fill:var(--mut)" font-size="11">${fK(v)}</text>`).join('');
      const dl = ms => new Date(ms).toLocaleDateString('de-DE', chartRange === '24h' ? { hour: '2-digit', minute: '2-digit' } : /5J|Alle/.test(chartRange) ? { month: '2-digit', year: 'numeric' } : { day: '2-digit', month: '2-digit', year: '2-digit' });
      const first = s[0], last = s[s.length - 1];
      const chg = last.v - last.c;
      body = `<div class="grid2" style="margin:6px 0 4px">
          <div class="stat"><div class="l"><i class="sw" style="background:${COL_VAL}"></i>${LV}</div><div class="v">${fEur(last.v, 0)}</div></div>
          <div class="stat"><div class="l"><i class="sw" style="background:${COL_INV}"></i>${LC}</div><div class="v">${fEur(last.c, 0)}</div></div></div>
        <div class="mut sm">Wertänderung im Zeitraum <span class="${sign(last.v - first.v)}">${fEur(last.v - first.v, 0)}</span> · G/V gesamt <span class="${sign(chg)}">${fEur(chg, 0)}</span></div>
        <div style="position:relative">
        <svg id="chart" viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;margin-top:8px;touch-action:pan-y">
          <line x1="0" x2="${W}" y1="${H - pb}" y2="${H - pb}" style="stroke:var(--axis)" stroke-width="1"/>
          ${grid}
          <path d="${path('c')}" fill="none" style="stroke:${COL_INV}" stroke-width="2" stroke-linejoin="round"/>
          <path d="${path('v')}" fill="none" style="stroke:${COL_VAL}" stroke-width="2" stroke-linejoin="round"/>
          <line id="cx" y1="${pt}" y2="${H - pb}" style="stroke:var(--mut)" stroke-width="1" visibility="hidden"/>
          <text x="2" y="${H - 6}" style="fill:var(--mut)" font-size="11">${dl(t0)}</text>
          <text x="${W - 2}" y="${H - 6}" style="fill:var(--mut)" font-size="11" text-anchor="end">${dl(t1)}</text>
        </svg>
        <div id="ctip" class="ctip hide"></div></div>
        <div class="mut sm" style="margin-top:4px">${G ? 'Gesamtwert = Bestandswert + bisherige Verkaufserlöse. Investiert = Summe aller Käufe. ' : ''}Antippen oder wischen für Details. Kurse: Kraken (stündlich/täglich/wöchentlich), Endpunkt live.</div>`;
      chartData = { s, x, y, W };
    }
    return `<div class="card"><div class="seg">${ranges}</div>${body}</div>`;
  }
  let chartData = null, tipTimer = null;
  function bindChart() {
    const svg = document.getElementById('chart'); if (!svg || !chartData) return;
    const tip = document.getElementById('ctip'), cx = document.getElementById('cx');
    const show = e => {
      const r = svg.getBoundingClientRect();
      const px = ((e.touches ? e.touches[0].clientX : e.clientX) - r.left) / r.width * chartData.W;
      const { s, x } = chartData;
      let best = s[0]; s.forEach(d => { if (Math.abs(x(d.t) - px) < Math.abs(x(best.t) - px)) best = d; });
      cx.setAttribute('x1', x(best.t)); cx.setAttribute('x2', x(best.t)); cx.setAttribute('visibility', 'visible');
      tip.innerHTML = `<b>${fDate(new Date(best.t).toISOString())}${chartRange === '24h' ? ' ' + new Date(best.t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : ''}</b><br>1 BTC ${fEur(best.p, 0)}<br><i class="sw" style="background:${COL_VAL}"></i>${chartMode === 'gesamt' ? 'Gesamtwert' : 'Wert'} ${fEur(best.v, 0)}${chartMode === 'gesamt' && best.proc ? `<br><span class="mut">davon Verkäufe ${fEur(best.proc, 0)}</span>` : ''}<br><i class="sw" style="background:${COL_INV}"></i>Investiert ${fEur(best.c, 0)}<br>G/V <span class="${sign(best.v - best.c)}">${fEur(best.v - best.c, 0)}</span><br><span class="mut">${fBtcS(best.btc)} BTC</span>`;
      tip.classList.remove('hide');
      const left = x(best.t) / chartData.W * r.width;
      tip.style.left = (left > r.width / 2 ? left - tip.offsetWidth - 10 : left + 10) + 'px';
    };
    const hide = () => { tip.classList.add('hide'); cx.setAttribute('visibility', 'hidden'); };
    svg.addEventListener('pointerdown', show); svg.addEventListener('pointermove', e => { if (e.pointerType === 'mouse' || e.buttons) show(e); });
    svg.addEventListener('touchmove', show, { passive: true });
    svg.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hide(); });
    svg.addEventListener('touchend', () => { clearTimeout(tipTimer); tipTimer = setTimeout(hide, 3000); });
  }

  // ---------- Berechnung ----------
  let R = null;
  function recompute() { R = C.compute(S.txs, { timeline: true }); }

  // ---------- Hell / Dunkel ----------
  function applyTheme() {
    const t = S.settings.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    if (t === 'light') document.documentElement.dataset.theme = 'light'; else delete document.documentElement.dataset.theme;
    document.getElementById('themeBtn').textContent = t === 'light' ? '☾' : '☀';
    document.querySelector('meta[name=theme-color]').content = t === 'light' ? '#f3f4f6' : '#121418';
  }
  document.getElementById('themeBtn').onclick = () => {
    S.settings.theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    save(); applyTheme();
  };
  applyTheme();

  // ---------- Navigation ----------
  let view = 'overview', addMode = 'buy';
  document.getElementById('nav').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    go(b.dataset.v);
  });
  function go(v) {
    view = v; detailId = null;
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
    render(); window.scrollTo(0, 0);
  }
  function render() {
    recompute(); renderHeader();
    const el = document.getElementById('view');
    el.innerHTML = ({ overview: vOverview, add: vAdd, lots: vLots, history: vHistory, news: vNews, more: vMore })[view]();
    if (view === 'add') bindAdd();
    if (view === 'more') bindMore();
    if (view === 'history') { bindHistory(); if (detailId) loadHistory(); }
    if (view === 'overview') { bindChart(); loadHistory(); }
    if (view === 'news') { bindNews(); loadNews(); }
  }

  // ---------- Übersicht ----------
  function vOverview() {
    if (!S.txs.length) return `<div class="card"><div class="big">Willkommen</div>
      <p class="mut">Noch keine Daten. Importiere deine CSV-Exporte von Kraken, Bitpanda und BSDEX oder lade ein Backup.</p>
      <button class="b p" onclick="APP.go('more')">Daten importieren</button>
      <button class="b w" onclick="APP.go('add')">Ersten Kauf erfassen</button></div>`;
    const P = R.perLoc;
    const tot = { btc: 0, cost: 0, free: 0, unknown: 0 };
    C.LOCS.forEach(l => { const p = P[l]; if (!p) return; tot.btc += p.btc; tot.cost += p.cost; tot.free += p.btcFree; tot.unknown += p.unknownBtc; });
    const val = price ? tot.btc * price : null;
    const pl = val !== null ? val - tot.cost : null;
    const G = chartMode === 'gesamt';
    let h = `<div class="seg" style="margin-top:4px">${[['bestand', 'Bestand'], ['gesamt', 'Gesamt inkl. Verkäufe']].map(([k, l]) => `<button class="${k === chartMode ? 'on' : ''}" onclick="APP.mode('${k}')">${l}</button>`).join('')}</div>`;
    if (G) h += vOverall();
    else h += `<div class="card"><div class="mut sm">Gesamtwert</div><div class="big">${fEur(val)}</div>
      <div class="mut">${fBtc(tot.btc)} BTC</div>
      <div class="grid2" style="margin-top:10px">
        <div class="stat"><div class="l">Einstand</div><div class="v">${fEur(tot.cost, 0)}</div></div>
        <div class="stat"><div class="l">Gewinn / Verlust</div><div class="v ${sign(pl)}">${fEur(pl, 0)} <span class="sm">${pl !== null ? fPct(pl / tot.cost * 100) : ''}</span></div></div>
        <div class="stat"><div class="l">Ø Kaufpreis</div><div class="v">${fEur(tot.btc ? tot.cost / (tot.btc - tot.unknown) : null, 0)}</div></div>
        <div class="stat"><div class="l">Steuerfrei verkaufbar</div><div class="v pos">${fBtcS(tot.free)} BTC</div></div>
      </div>
      <div class="bar"><i style="width:${tot.btc ? (tot.free / tot.btc * 100) : 0}%"></i></div>
      <div class="mut sm" style="margin-top:4px">${tot.btc ? Math.round(tot.free / tot.btc * 100) : 0} % älter als 1 Jahr${price ? ' · ' + fEur(tot.free * price, 0) : ''}</div></div>`;
    h += vChart();

    h += `<div class="card"><h2>Nach Ort</h2>`;
    C.LOCS.forEach(l => {
      const p = P[l]; if (!p || (p.btc < 1e-8 && l !== 'Coinomi')) return;
      const v = price ? p.btc * price : null, g = v !== null ? v - p.cost : null;
      h += `<div class="row"><div><b>${l}</b><div class="mut sm">${fBtc(p.btc)} BTC · frei ${fBtcS(p.btcFree)}</div></div>
        <div style="text-align:right"><div>${fEur(v, 0)}</div><div class="sm ${sign(g)}">${fEur(g, 0)}</div></div></div>`;
      if (l === 'Coinomi' && S.settings.coinomiBalance !== null && S.settings.coinomiBalance !== '') {
        const d = S.settings.coinomiBalance - p.btc;
        h += `<div class="sm ${Math.abs(d) < 1e-6 ? 'pos' : 'neg'}" style="padding:2px 0 6px">Wallet-Stand laut dir: ${fBtc(S.settings.coinomiBalance)} BTC · Differenz ${d >= 0 ? '+' : ''}${fBtc(d)}</div>`;
      }
    });
    h += `<div class="mut sm" style="margin-top:6px">Coinomi wird aus Ein-/Auszahlungen der Börsen berechnet. Den echten Stand kannst du unter „Mehr“ eintragen.</div></div>`;

    // nächste Freigaben
    const groups = [];
    R.lots.filter(l => !l.taxFree).forEach(l => {
      const k = l.freeFrom.slice(0, 10), g = groups.find(x => x.k === k);
      if (g) { g.btc += l.btc; if (!g.locs.includes(l.loc)) g.locs.push(l.loc); } else groups.push({ k, d: l.freeFrom, acq: l.acq, btc: l.btc, locs: [l.loc] });
    });
    const soon = groups.filter(g => g.btc >= DUST).slice(0, 4);
    if (soon.length) {
      h += `<div class="card"><h2>Als Nächstes steuerfrei</h2>`;
      soon.forEach(g => { h += `<div class="row"><div>${fDate(g.d)}<div class="mut sm">${g.locs.join(', ')} · gekauft ${fDate(g.acq)}</div></div><div>${fBtc(g.btc)}</div></div>`; });
      h += `<button class="b w" onclick="APP.go('lots')">Alle Lose ansehen</button></div>`;
    }
    if (R.warnings.length) {
      h += `<div class="card"><h2>Hinweise</h2>${R.warnings.slice(0, 6).map(w => `<div class="row sm"><span class="pill warn">!</span><div style="flex:1">${esc(w.msg)}</div></div>`).join('')}</div>`;
    }
    const lb = S.lastBackup ? (Date.now() - S.lastBackup) / 864e5 : Infinity;
    if (lb > 30) h += `<div class="card"><b>Backup fällig</b><div class="mut sm">${S.lastBackup ? 'Letztes Backup vor ' + Math.floor(lb) + ' Tagen.' : 'Noch kein Backup gemacht.'} Deine Daten liegen nur auf diesem Handy.</div><button class="b p" onclick="APP.backup()">Backup in Google Drive speichern</button></div>`;
    return h;
  }

  // ---------- Gesamtbild inkl. Verkäufe ----------
  function vOverall() {
    const O = C.overall(R.summary, price), sm = R.summary;
    if (!sm.invested) return '';
    if (O.pl === null) return `<div class="card"><h2>Gesamtbild inkl. Verkäufe</h2><div class="mut">Kurs wird geladen…</div></div>`;
    const totW = Math.max(O.total, O.invested) || 1;
    const line = (l, v, cls, sub) => `<div class="row"><div>${l}${sub ? `<div class="mut sm">${sub}</div>` : ''}</div><div class="${cls || ''}" style="text-align:right">${v}</div></div>`;
    let h = `<div class="card"><h2>Gesamtbild inkl. Verkäufe</h2>
      <div class="mut sm">Gewinn / Verlust insgesamt</div>
      <div class="big ${sign(O.pl)}">${O.pl >= 0 ? '+' : ''}${fEur(O.pl, 0)} <span style="font-size:18px">${fPct(O.pct)}</span></div>
      <div class="mut sm">Verkaufserlöse + heutiger Bestandswert gegenüber allem, was du je in BTC gesteckt hast</div>
      <div style="margin-top:12px">
        <div class="mut sm">Investiert</div>
        <div class="bar" style="height:12px"><i style="width:${O.invested / totW * 100}%;background:var(--c-inv)"></i></div>
        <div class="mut sm" style="margin-top:8px">Zurück + noch da</div>
        <div class="bar" style="height:12px;display:flex"><i style="width:${O.proceeds / totW * 100}%;background:var(--pos)"></i><i style="width:${O.value / totW * 100}%;background:var(--c-val)"></i></div>
        <div class="mut sm" style="margin-top:4px"><i class="sw" style="background:var(--pos)"></i>Verkaufserlöse <i class="sw" style="background:var(--c-val);margin-left:8px"></i>Bestandswert</div>
      </div>
      <div style="margin-top:8px">
      ${line('Investiert', fEur(O.invested, 0), '', sm.buys + (sm.buys === 1 ? ' Kauf' : ' Käufe') + ' inkl. Gebühren')}
      ${line('Verkaufserlöse', '+' + fEur(O.proceeds, 0), 'pos', sm.sells + (sm.sells === 1 ? ' Verkauf' : ' Verkäufe') + ', Geld bereits zurück')}
      ${line('Bestandswert heute', '+' + fEur(O.value, 0), '', fBtcS(sm.btc) + ' BTC × ' + fEur(price, 0))}
      ${line('<b>Gesamtwert</b>', '<b>' + fEur(O.total, 0) + '</b>')}
      ${line('<b>Gewinn / Verlust</b>', `<b>${fEur(O.pl, 0)}</b>`, sign(O.pl))}
      </div>
      <div class="mut sm" style="margin:12px 0 2px">Woraus sich das zusammensetzt</div>
      ${line('Realisiert (Verkäufe)', fEur(O.realized, 0), sign(O.realized), 'Erlös minus FIFO-Einstand der verkauften BTC')}
      ${line('Unrealisiert (Bestand)', fEur(O.unrealized, 0), sign(O.unrealized), 'Bestandswert minus FIFO-Einstand')}
      ${Math.abs(O.other) >= 1 ? line('Rewards / Abgänge', fEur(O.other, 0), sign(O.other), sm.incomeBtc > 0 ? 'Rewards ' + fEur(sm.incomeEur, 0) + ' (gratis erhalten), abzüglich Abgänge ohne Erlös' : 'Abgänge ohne Erlös (z. B. Netzwerkgebühren)') : ''}
      <div class="mut sm" style="margin-top:8px">Netto noch im Markt: ${fEur(O.netInvested, 0)} (investiert minus Verkaufserlöse).${O.netInvested > 0 && sm.btc > 0 ? ' Ab ' + fEur(O.netInvested / sm.btc, 0) + ' pro BTC bist du insgesamt im Plus.' : ''}${sm.missingEur ? ' ' + sm.missingEur + ' Buchungen ohne EUR-Wert sind nicht enthalten.' : ''}</div>
    </div>`;
    return h;
  }

  // ---------- Erfassen ----------
  function locOptions(sel, exclude) { return C.LOCS.filter(l => l !== exclude).map(l => `<option ${l === sel ? 'selected' : ''}>${l}</option>`).join(''); }
  function vAdd() {
    const st = S.settings;
    const seg = ['buy', 'sell', 'transfer'].map(m => `<button data-m="${m}" class="${addMode === m ? 'on' : ''}">${{ buy: 'Kauf', sell: 'Verkauf', transfer: 'Transfer' }[m]}</button>`).join('');
    const now = localDT(new Date());
    const p = price ? Math.round(price) : '';
    let h = `<div class="card"><div class="seg" id="seg">${seg}</div>`;
    if (addMode === 'buy' || addMode === 'sell') {
      h += `<label>${addMode === 'buy' ? 'Betrag in € (inkl. Gebühr)' : 'Erlös in €'}</label>
        <input id="fAmt" inputmode="decimal" value="${addMode === 'buy' ? st.defaultAmount : ''}" placeholder="z. B. 500">
        <label>Preis pro BTC in € <a href="#" id="fRefresh" class="sm">↻ aktuell</a></label>
        <div class="stepper"><button class="b" id="fMinus">−${st.priceStep}</button><input id="fPrice" inputmode="decimal" value="${p}"><button class="b" id="fPlus">+${st.priceStep}</button></div>
        <label>Ort</label><select id="fLoc">${locOptions(addMode === 'buy' ? st.defaultLoc : st.sellLoc)}</select>
        <label>Zeitpunkt</label><input id="fDate" type="datetime-local" value="${now}">
        <div class="calc" id="fCalc"></div>
        <button class="b p" id="fSave">${addMode === 'buy' ? 'Kauf speichern' : 'Verkauf speichern'}</button>`;
    } else {
      h += `<label>Von</label><select id="fFrom">${locOptions('Kraken')}</select>
        <label>Nach</label><select id="fTo">${locOptions('Coinomi')}</select>
        <label>Menge BTC</label><input id="fBtc" inputmode="decimal" placeholder="0,01">
        <label>Netzwerkgebühr BTC (optional)</label><input id="fFee" inputmode="decimal" placeholder="0">
        <label>Zeitpunkt</label><input id="fDate" type="datetime-local" value="${now}">
        <div class="calc mut sm">Transfers sind keine Verkäufe. Die BTC behalten ihr ursprüngliches Kaufdatum (FIFO am Quell-Ort).</div>
        <button class="b p" id="fSave">Transfer speichern</button>`;
    }
    h += `</div><div class="mut sm" style="padding:0 4px">Manuelle Einträge werden automatisch ausgeblendet, sobald ein CSV-Import desselben Ortes diesen Tag abdeckt. So entstehen keine Doppelungen.</div>`;
    return h;
  }
  function bindAdd() {
    document.getElementById('seg').onclick = e => { const b = e.target.closest('button'); if (b) { addMode = b.dataset.m; render(); } };
    const $ = id => document.getElementById(id);
    if (addMode === 'transfer') {
      $('fSave').onclick = () => {
        const btc = parseNum($('fBtc').value), fee = parseNum($('fFee').value) || 0;
        if (!(btc > 0)) return toast('Bitte BTC-Menge eingeben');
        if ($('fFrom').value === $('fTo').value) return toast('Von und Nach sind gleich');
        addTx({ type: 'transfer', loc: $('fFrom').value, to: $('fTo').value, btc, feeBtc: fee, date: new Date($('fDate').value).toISOString() });
        toast('Transfer gespeichert'); go('history');
      };
      return;
    }
    const step = S.settings.priceStep;
    const upd = () => {
      const amt = parseNum($('fAmt').value), pr = parseNum($('fPrice').value), loc = $('fLoc').value;
      const rate = (S.settings.feeRates[loc] || 0) / 100;
      let h = '';
      if (amt > 0 && pr > 0) {
        if (addMode === 'buy') {
          const q = C.quickBuy(amt, pr, rate);
          h = `<div class="row"><span class="mut">Gebühr (${(rate * 100).toLocaleString('de-DE')} %)</span><span>${fEur(q.fee)}</span></div>
               <div class="row"><span class="mut">Netto investiert</span><span>${fEur(q.net)}</span></div>
               <div class="row"><b>BTC</b><b class="acc">${fBtc(q.btc)}</b></div>`;
        } else {
          const btc = Math.round(amt / pr * 1e8) / 1e8;
          const sim = C.compute(S.txs.concat([{ id: 'sim', src: 'manual', keep: true, type: 'sell', loc, btc, eur: amt, date: new Date($('fDate').value || Date.now()).toISOString() }]));
          const s = sim.sales.find(x => x.id === 'sim');
          h = `<div class="row"><b>BTC</b><b class="acc">${fBtc(btc)}</b></div>`;
          if (s) h += `<div class="row"><span class="mut">davon steuerfrei (FIFO)</span><span class="pos">${fBtc(btc - s.btcTaxable)}</span></div>
               <div class="row"><span class="mut">steuerpflichtiger Gewinn</span><span class="${s.btcTaxable > 0 ? 'neg' : ''}">${fEur(s.gainTaxable)}</span></div>`;
          if (sim.warnings.some(w => w.id === 'sim')) h += `<div class="sm neg">Mehr als der Bestand bei ${loc}!</div>`;
        }
      }
      $('fCalc').innerHTML = h || '<span class="mut sm">Betrag und Preis eingeben</span>';
    };
    ['fAmt', 'fPrice', 'fLoc', 'fDate'].forEach(id => $(id).addEventListener('input', upd));
    const bump = d => { const v = parseNum($('fPrice').value) || Math.round(price || 0); $('fPrice').value = Math.max(0, Math.round(v + d)); upd(); };
    $('fMinus').onclick = () => bump(-step);
    $('fPlus').onclick = () => bump(step);
    $('fRefresh').onclick = async e => { e.preventDefault(); const p = await fetchPrice(); if (p) { $('fPrice').value = Math.round(p); upd(); } else toast('Kurs nicht erreichbar'); };
    if (!price) fetchPrice().then(p => { if (p && !$('fPrice').value) { $('fPrice').value = Math.round(p); upd(); } });
    $('fSave').onclick = () => {
      const amt = parseNum($('fAmt').value), pr = parseNum($('fPrice').value), loc = $('fLoc').value;
      if (!(amt > 0 && pr > 0)) return toast('Betrag und Preis prüfen');
      const date = new Date($('fDate').value).toISOString();
      if (addMode === 'buy') {
        const q = C.quickBuy(amt, pr, (S.settings.feeRates[loc] || 0) / 100);
        addTx({ type: 'buy', loc, btc: q.btc, eur: amt, feeEur: q.fee, price: pr, date });
        toast('Kauf gespeichert: ' + fBtc(q.btc) + ' BTC');
      } else {
        addTx({ type: 'sell', loc, btc: Math.round(amt / pr * 1e8) / 1e8, eur: amt, price: pr, date });
        toast('Verkauf gespeichert');
      }
      go('overview');
    };
    upd();
  }
  function addTx(t) {
    t.id = 'manual:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    t.src = 'manual';
    S.txs.push(t); save();
  }

  // ---------- Steuer / Lose ----------
  let lotFilter = 'alle', showDust = false;
  const DUST = 0.00001;
  function vLots() {
    const now = new Date();
    const lots = R.lots.filter(l => lotFilter === 'alle' || l.loc === lotFilter);
    const free = lots.filter(l => l.taxFree).reduce((s, l) => s + l.btc, 0);
    const in30 = lots.filter(l => !l.taxFree && new Date(l.freeFrom) - now < 30 * 864e5).reduce((s, l) => s + l.btc, 0);
    const in90 = lots.filter(l => !l.taxFree && new Date(l.freeFrom) - now < 90 * 864e5).reduce((s, l) => s + l.btc, 0);
    const locs = ['alle'].concat(C.LOCS.filter(l => R.perLoc[l] && R.perLoc[l].btc > 1e-8));
    let h = `<div class="card"><div class="seg" id="lotSeg">${locs.map(l => `<button class="${l === lotFilter ? 'on' : ''}" onclick="APP.lotFilter('${l}')">${l === 'alle' ? 'Alle' : l}</button>`).join('')}</div>
      <div class="mut sm">Heute steuerfrei verkaufbar</div><div class="big pos">${fBtc(free)} BTC</div>
      <div class="mut">${price ? fEur(free * price, 0) : ''}</div>
      <div class="grid2" style="margin-top:10px"><div class="stat"><div class="l">+ in 30 Tagen</div><div class="v">${fBtcS(in30)}</div></div>
      <div class="stat"><div class="l">+ in 90 Tagen</div><div class="v">${fBtcS(in90)}</div></div></div>
      <div class="mut sm" style="margin-top:8px">FIFO je Ort: verkauft wird zuerst das älteste Los am jeweiligen Ort. Bei Transfers behalten die BTC ihr Kaufdatum.</div></div>`;

    // realisierte Gewinne je Jahr
    const years = {};
    R.sales.forEach(s => { const y = new Date(s.date).getFullYear(); (years[y] = years[y] || { tax: 0, free: 0, n: 0, btc: 0, eur: 0 }); years[y].tax += s.gainTaxable; years[y].free += s.gainFree; years[y].n++; years[y].btc += s.btc; years[y].eur += s.proceeds || 0; });
    const ys = Object.keys(years).sort().reverse();
    if (ys.length) {
      h += `<div class="card"><h2>Verkäufe je Jahr</h2>`;
      ys.forEach(y => {
        const lim = y >= 2024 ? 1000 : 600, Y = years[y];
        h += `<div class="row"><div><b>${y}</b><div class="mut sm">${Y.n} Verkäufe · ${fBtcS(Y.btc)} BTC · ${fEur(Y.eur, 0)}</div></div>
          <div style="text-align:right"><div class="${Y.tax > 0 ? 'neg' : ''}">stpfl. ${fEur(Y.tax, 0)}</div><div class="sm mut">steuerfrei ${fEur(Y.free, 0)}</div>
          ${Y.tax > 0 ? `<div class="sm ${Y.tax >= lim ? 'neg' : 'pos'}">${Y.tax >= lim ? 'über' : 'unter'} Freigrenze ${lim} €</div>` : ''}</div></div>`;
      });
      h += `<div class="mut sm" style="margin-top:6px">Freigrenze für private Veräußerungsgeschäfte (§23 EStG): 600 € bis 2023, 1.000 € ab 2024, gilt für alle privaten Veräußerungsgewinne zusammen. Keine Steuerberatung.</div></div>`;
    }

    const dust = lots.filter(l => l.btc < DUST);
    const shown = showDust ? lots : lots.filter(l => l.btc >= DUST);
    h += `<div class="card"><h2>Offene Lose (${shown.length})</h2>`;
    if (dust.length) h += `<div class="mut sm" style="margin-bottom:6px">${dust.length} Kleinstbeträge (Rewards, zusammen ${fBtc(dust.reduce((s, l) => s + l.btc, 0))} BTC) ${showDust ? 'eingeblendet' : 'ausgeblendet'} · <a href="#" onclick="APP.toggleDust();return false">${showDust ? 'ausblenden' : 'zeigen'}</a></div>`;
    shown.slice().reverse().forEach(l => {
      const v = price && l.cpb !== null ? (price - l.cpb) * l.btc : null;
      const days = Math.ceil((new Date(l.freeFrom) - now) / 864e5);
      h += `<div class="row tx"><div><div>${fBtc(l.btc)} <span class="mut sm">${l.loc}</span></div>
        <div class="mut sm">Kauf ${fDate(l.acq)} · ${l.cpb !== null ? fEur(l.cpb, 0) + '/BTC' : 'Einstand unbekannt'}${l.origLoc && l.origLoc !== l.loc ? ' · von ' + l.origLoc : ''}${l.estimated ? ' · geschätzt' : ''}</div></div>
        <div class="r">${l.taxFree ? '<span class="pill free">steuerfrei</span>' : `<span class="pill wait">frei ab ${fDate(l.freeFrom)}</span><div class="mut sm">${days} Tage</div>`}
        <div class="sm ${sign(v)}">${fEur(v, 0)}</div></div></div>`;
    });
    return h + '</div>';
  }

  // ---------- Verlauf ----------
  let histLimit = 60;
  const TYPE = { buy: 'Kauf', sell: 'Verkauf', in: 'Einzahlung', out: 'Auszahlung', income: 'Reward', transfer: 'Transfer', fee: 'Abgang' };
  let detailId = null;
  function vHistory() {
    if (detailId) return vTrade(detailId);
    const txs = S.txs.slice().sort((a, b) => a.date < b.date ? 1 : -1);
    const saleById = {}; R.sales.forEach(s => { saleById[s.id] = s; });
    let h = `<div class="card"><h2>Verlauf (${txs.length})</h2>`;
    txs.slice(0, histLimit).forEach(t => {
      const sup = R.superseded.has(t.id);
      let detail = '';
      if (t.type === 'out') detail = '→ ' + (R.destOf[t.id] || t.to || 'Coinomi');
      if (t.type === 'in') detail = '← ' + (R.srcOf[t.id] || t.from || 'Coinomi');
      if (t.type === 'transfer') detail = '→ ' + t.to;
      const s = saleById[t.id];
      if (s && s.btcTaxable > 1e-9) detail += ' stpfl. ' + fEur(s.gainTaxable, 0);
      if (t.note) detail += ' ' + t.note;
      const sgn = { buy: '+', income: '+', in: '+', sell: '−', out: '−', transfer: '', fee: '−' }[t.type];
      h += `<div class="row tx click" data-open="${esc(t.id)}" style="${sup ? 'opacity:.45' : ''}"><div><div><b>${TYPE[t.type] || t.type}</b> <span class="mut sm">${t.loc}</span>${t.src === 'manual' ? ' <span class="pill">manuell</span>' : ''}${sup ? ' <span class="pill">durch Import ersetzt</span>' : ''}</div>
        <div class="mut sm">${fDate(t.date)} ${esc(detail)}</div></div>
        <div class="r"><div>${sgn}${fBtc(t.btc)}</div><div class="mut sm">${t.eur !== undefined && t.eur !== null ? fEur(t.eur) : ''}</div>
        ${perf(t)}</div><span class="chev">›</span></div>`;
    });
    if (txs.length > histLimit) h += `<button class="b w" id="more">Mehr anzeigen</button>`;
    return h + '</div>';
  }
  // kleine G/V-Zeile in der Liste (nur Käufe/Rewards mit Einstand und Verkäufe)
  function perf(t) {
    if (!price || R.superseded.has(t.id) || t.ignored) return '';
    if (t.type === 'buy' && t.eur && t.btc) { const c = (price / (t.eur / t.btc) - 1) * 100; return `<div class="sm ${sign(c)}">${fPct(c)}</div>`; }
    if (t.type === 'sell') { const s = R.sales.find(x => x.id === t.id); if (s && s.parts.every(p => p.gain !== null)) { const g = s.parts.reduce((a, p) => a + p.gain, 0); return `<div class="sm ${sign(g)}">${g >= 0 ? '+' : ''}${fEur(g, 0)}</div>`; } }
    return '';
  }
  function openTrade(id) {
    detailId = id; history.pushState({ trade: id }, ''); render(); window.scrollTo(0, 0);
  }
  function closeTrade() { if (history.state && history.state.trade) history.back(); else { detailId = null; render(); } }
  window.addEventListener('popstate', () => { const id = (history.state && history.state.trade) || null; if (id !== detailId) { detailId = id; if (view === 'history') { render(); window.scrollTo(0, 0); } } });
  function bindHistory() {
    const m = document.getElementById('more'); if (m) m.onclick = () => { histLimit += 100; render(); };
    document.querySelectorAll('[data-open]').forEach(r => r.onclick = () => openTrade(r.dataset.open));
    const b = document.getElementById('tBack'); if (b) b.onclick = closeTrade;
    const d = document.getElementById('tDel'); if (d) d.onclick = () => {
      if (!confirm('Eintrag löschen?')) return;
      S.txs = S.txs.filter(t => t.id !== d.dataset.id); save(); closeTrade();
    };
  }

  // ---------- Einzelner Trade ----------
  const fDays = d => d < 1 ? 'unter 1 Tag' : d < 60 ? d + (d === 1 ? ' Tag' : ' Tage') : d < 730 ? Math.round(d / 30.44) + ' Monate (' + d + ' Tage)' : (d / 365.25).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' Jahre (' + d + ' Tage)';
  function tradeChart(fromMs, refPrice, refLabel, toMs) {
    if (!hist || !hist.p) return '';
    const end = toMs || Date.now();
    const pts = hist.p.filter(p => p[0] >= fromMs - 864e5 && p[0] <= end);
    if (price && !toMs) pts.push([Date.now(), price]);
    // zu dichte Reihen ausdünnen
    const step = Math.max(1, Math.floor(pts.length / 300));
    const s = pts.filter((p, i) => i % step === 0 || i === pts.length - 1);
    if (s.length < 2) return '';
    const W = Math.max(280, Math.min(616, window.innerWidth) - 52), H = 150, pt = 8, pb = 20;
    const vals = s.map(p => p[1]).concat(refPrice ? [refPrice] : []);
    const hi = Math.max(...vals), lo = Math.min(...vals), pad = (hi - lo) * 0.08 || hi * 0.02;
    const maxY = hi + pad, minY = lo - pad, t0 = s[0][0], t1 = s[s.length - 1][0];
    const x = t => (t - t0) / (t1 - t0 || 1) * W, y = v => pt + (1 - (v - minY) / (maxY - minY || 1)) * (H - pt - pb);
    const d = s.map((p, i) => (i ? 'L' : 'M') + x(p[0]).toFixed(1) + ',' + y(p[1]).toFixed(1)).join('');
    const last = s[s.length - 1][1], up = !refPrice || last >= refPrice;
    const dl = ms => new Date(ms).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;margin-top:10px">
      <line x1="0" x2="${W}" y1="${H - pb}" y2="${H - pb}" style="stroke:var(--axis)" stroke-width="1"/>
      ${refPrice ? `<line x1="0" x2="${W}" y1="${y(refPrice)}" y2="${y(refPrice)}" style="stroke:var(--c-inv)" stroke-width="1.5" stroke-dasharray="4 4"/>
      <text x="2" y="${y(refPrice) - 4}" style="fill:var(--c-inv)" font-size="11">${refLabel} ${fEur(refPrice, 0)}</text>` : ''}
      <path d="${d}" fill="none" style="stroke:${up ? 'var(--pos)' : 'var(--neg)'}" stroke-width="2" stroke-linejoin="round"/>
      <text x="2" y="${H - 5}" style="fill:var(--mut)" font-size="11">${dl(t0)}</text>
      <text x="${W - 2}" y="${H - 5}" style="fill:var(--mut)" font-size="11" text-anchor="end">${toMs ? dl(t1) : 'heute'}</text>
    </svg><div class="mut sm">BTC-Kurs seit ${refLabel === 'Verkauf' ? 'dem Verkauf' : 'dem Kauf'}</div>`;
  }
  function vTrade(id) {
    const t = S.txs.find(x => x.id === id);
    if (!t) { detailId = null; return vHistory(); }
    const D = C.tradeDetail(R, id, price);
    const line = (l, v, cls, sub) => `<div class="row"><div>${l}${sub ? `<div class="mut sm">${sub}</div>` : ''}</div><div class="${cls || ''}" style="text-align:right">${v}</div></div>`;
    const when = new Date(t.date).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    let h = `<button class="b" id="tBack" style="margin-top:4px">‹ Verlauf</button>
      <div class="card"><div class="mut sm">${TYPE[t.type] || t.type} · ${esc(t.loc)}${t.to ? ' → ' + esc(t.to) : ''} · ${when}</div>
      <div class="big">${fBtc(t.btc)} BTC</div>
      ${t.eur !== undefined && t.eur !== null ? `<div class="mut">${fEur(t.eur)}${t.eurEstimated ? ' (geschätzt)' : t.fx ? ' (umgerechnet aus ' + t.usd.toLocaleString('de-DE', { style: 'currency', currency: 'USD' }) + ')' : ''}</div>` : ''}
      ${t.note ? `<div class="mut sm">${esc(t.note)}</div>` : ''}`;
    if (!D) h += `<div class="pill" style="margin-top:8px">${R.superseded.has(id) ? 'durch Import ersetzt' : 'ignoriert'} – fließt nicht in die Berechnung ein</div>`;
    h += `</div>`;

    if (D && D.kind === 'buy') {
      const isBuy = t.type === 'buy';
      if (D.pl !== null) {
        h += `<div class="card"><h2>Performance</h2>
          <div class="mut sm">Gewinn / Verlust dieses ${isBuy ? 'Kaufs' : 'Rewards'}</div>
          <div class="big ${sign(D.pl)}">${D.pl >= 0 ? '+' : ''}${fEur(D.pl)} <span style="font-size:18px">${fPct(D.pct)}</span></div>
          <div class="mut sm">${D.open ? (D.soldBtc > 1e-10 ? 'Heutiger Wert des Rests plus Verkaufserlöse' : 'Heutiger Wert') : 'Verkaufserlöse'} gegenüber dem Einstand</div>
          <div style="margin-top:8px">
          ${line(isBuy ? 'Kaufpreis' : 'Kurs bei Zufluss', fEur(D.cpb, 0) + ' /BTC')}
          ${line('Kurs heute', fEur(price, 0) + ' /BTC', '', D.priceChg !== null ? `<span class="${sign(D.priceChg)}">${fPct(D.priceChg)}</span> seit ${isBuy ? 'Kauf' : 'Zufluss'}` : '')}
          ${line('Einstand', fEur(D.basis), '', D.goneBtc > 1e-8 ? 'ohne ' + fBtc(D.goneBtc) + ' BTC, die als Gebühr/Abgang weg sind' : '')}
          ${D.heldBtc > 1e-10 ? line('Noch im Bestand', fEur(D.value), '', fBtc(D.heldBtc) + ' BTC' + (D.held.length ? ' · ' + [...new Set(D.held.map(l => l.loc))].join(', ') : '')) : ''}
          ${D.soldBtc > 1e-10 ? line('Bereits verkauft', fEur(D.soldProceeds), '', fBtc(D.soldBtc) + ' BTC in ' + D.sold.length + (D.sold.length === 1 ? ' Verkauf' : ' Verkäufen')) : ''}
          ${line('Haltedauer', fDays(D.days), '', D.open ? 'seit ' + fDate(t.date) : 'bis zum letzten Verkauf')}
          ${line('Steuer', D.taxFree ? '<span class="pill free">steuerfrei</span>' : `<span class="pill wait">frei ab ${fDate(D.freeFrom)}</span>`, '', D.taxFree ? 'länger als 1 Jahr gehalten' : 'noch ' + Math.ceil((new Date(D.freeFrom) - Date.now()) / 864e5) + ' Tage')}
          </div>${tradeChart(+new Date(t.date), D.cpb, isBuy ? 'Kauf' : 'Zufluss')}</div>`;
        if (D.sold.length) {
          h += `<div class="card"><h2>Verkauft aus diesem ${isBuy ? 'Kauf' : 'Reward'} (FIFO)</h2>`;
          D.sold.forEach(p => {
            h += `<div class="row tx click" data-open="${esc(p.saleId)}"><div><div>${fDate(p.date)} <span class="mut sm">${esc(p.loc)}</span></div><div class="mut sm">${fBtc(p.btc)} BTC · ${p.taxFree ? 'steuerfrei' : 'steuerpflichtig'}</div></div>
              <div class="r"><div>${fEur(p.proceeds, 0)}</div><div class="sm ${sign(p.gain)}">${p.gain !== null ? (p.gain >= 0 ? '+' : '') + fEur(p.gain, 0) : '–'}</div></div><span class="chev">›</span></div>`;
          });
          h += `</div>`;
        }
      } else h += `<div class="card"><h2>Performance</h2><div class="mut">${D.cpb === null ? 'Für diesen Eintrag ist kein EUR-Wert bekannt, daher lässt sich keine Performance berechnen.' : 'Kurs wird geladen…'}</div></div>`;
    } else if (D && D.kind === 'sell') {
      h += `<div class="card"><h2>Performance</h2>`;
      if (D.pl !== null) h += `<div class="mut sm">Gewinn / Verlust dieses Verkaufs</div>
          <div class="big ${sign(D.pl)}">${D.pl >= 0 ? '+' : ''}${fEur(D.pl)} <span style="font-size:18px">${fPct(D.pct)}</span></div>
          <div class="mut sm">Erlös gegenüber dem FIFO-Einstand der verkauften BTC</div>`;
      else h += `<div class="mut">Für einen Teil der verkauften BTC ist kein Einstand bekannt.</div>`;
      h += `<div style="margin-top:8px">
          ${line('Ø Kaufpreis (FIFO)', fEur(D.avgBuyPrice, 0) + ' /BTC')}
          ${line('Verkaufspreis', fEur(D.sellPrice, 0) + ' /BTC', '', D.avgBuyPrice && D.sellPrice ? `<span class="${sign(D.sellPrice - D.avgBuyPrice)}">${fPct((D.sellPrice / D.avgBuyPrice - 1) * 100)}</span> gegenüber Kauf` : '')}
          ${line('Einstand', fEur(D.cost))}
          ${line('Erlös', fEur(D.proceeds))}
          ${line('Ø Haltedauer', fDays(Math.round(D.avgDays)))}
          ${line('Steuerpflichtiger Teil', fEur(D.sale.gainTaxable), D.sale.btcTaxable > 1e-9 ? sign(-D.sale.gainTaxable) : '', fBtc(D.sale.btcTaxable) + ' BTC unter 1 Jahr gehalten')}
          ${D.valueToday !== null ? line('Wert heute', fEur(D.valueToday, 0), '', `Hättest du behalten: <span class="${sign(D.valueToday - (D.proceeds || 0))}">${D.valueToday - (D.proceeds || 0) >= 0 ? '+' : ''}${fEur(D.valueToday - (D.proceeds || 0), 0)}</span> gegenüber dem Erlös`) : ''}
        </div>${tradeChart(+new Date(t.date), D.sellPrice, 'Verkauf')}</div>
        <div class="card"><h2>Verkaufte Lose (FIFO)</h2>`;
      D.parts.forEach(p => {
        const src = p.srcId && S.txs.some(x => x.id === p.srcId);
        h += `<div class="row tx${src ? ' click" data-open="' + esc(p.srcId) : ''}"><div><div>Kauf ${fDate(p.acq)}</div><div class="mut sm">${fBtc(p.btc)} BTC · ${p.cpb !== null && p.cpb !== undefined ? fEur(p.cpb, 0) + '/BTC' : 'Einstand unbekannt'} · ${fDays(p.days)}</div></div>
          <div class="r"><div class="${sign(p.gain)}">${p.gain !== null ? (p.gain >= 0 ? '+' : '') + fEur(p.gain, 0) : '–'}</div><div class="sm">${p.taxFree ? '<span class="pill free">steuerfrei</span>' : '<span class="pill wait">stpfl.</span>'}</div></div>${src ? '<span class="chev">›</span>' : ''}</div>`;
      });
      h += `</div>`;
    } else if (D) {
      let info = '';
      if (t.type === 'out') info = 'Ziel: ' + (R.destOf[t.id] || t.to || 'Coinomi');
      if (t.type === 'in') info = 'Herkunft: ' + (R.srcOf[t.id] || t.from || 'Coinomi');
      if (t.feeBtc) info += (info ? ' · ' : '') + 'Netzwerkgebühr ' + fBtc(t.feeBtc) + ' BTC';
      h += `<div class="card"><h2>Details</h2>${info ? `<div>${esc(info)}</div>` : ''}<div class="mut sm" style="margin-top:6px">${t.type === 'fee' ? 'Abgang ohne Erlös.' : 'Transfers ändern nur den Ort, nicht Einstand oder Kaufdatum.'} Eine Performance gibt es nur für Käufe, Rewards und Verkäufe.</div></div>`;
    }
    if (t.src === 'manual') h += `<button class="b w danger" id="tDel" data-id="${esc(t.id)}">Eintrag löschen</button>`;
    return h;
  }

  // ---------- Mehr ----------
  function vMore() {
    const st = S.settings;
    const counts = {}; S.txs.forEach(t => { counts[t.src] = (counts[t.src] || 0) + 1; });
    return `<div class="card"><h2>Import</h2>
      <div class="mut sm">Kraken: Ledger-Export (CSV). Bitpanda: Transaktions-CSV. BSDEX: Transaktionshistorie je Jahr. Mehrere Dateien gleichzeitig möglich, doppelte Einträge werden erkannt.</div>
      <button class="b p" id="bImport">CSV-Dateien importieren</button>
      <div class="mut sm" style="margin-top:8px">Gespeichert: ${['kraken', 'bitpanda', 'bsdex', 'manual'].map(k => k + ' ' + (counts[k] || 0)).join(' · ')}</div></div>

      <div class="card"><h2>Backup</h2>
      <div class="mut sm">Speichert alle Daten als JSON-Datei. Im Teilen-Menü „In Drive speichern“ wählen.${S.lastBackup ? ' Letztes Backup: ' + fDate(new Date(S.lastBackup).toISOString()) : ''}</div>
      <button class="b p" onclick="APP.backup()">Backup in Google Drive speichern</button>
      <button class="b w" id="bRestore">Backup laden (z. B. aus Drive)</button></div>

      <div class="card"><h2>Coinomi-Wallet</h2>
      <label>Tatsächlicher Stand in BTC (zum Abgleich)</label>
      <input id="sCoin" inputmode="decimal" value="${st.coinomiBalance !== null && st.coinomiBalance !== undefined ? String(st.coinomiBalance).replace('.', ',') : ''}" placeholder="z. B. 0,32943702">
      ${coinDiffBtn()}
      <div class="mut sm" style="margin-top:6px">Berechnet: ${fBtc(R.perLoc.Coinomi ? R.perLoc.Coinomi.btc : 0)} BTC. Auszahlungen ohne Gegenstück bei einer anderen Börse landen rechnerisch hier, Einzahlungen ohne Gegenstück kommen von hier.</div></div>

      <div class="card"><h2>Einstellungen</h2>
      <label>Standardbetrag Kauf (€)</label><input id="sAmt" inputmode="decimal" value="${st.defaultAmount}">
      <label>Schrittweite Preis (€)</label><input id="sStep" inputmode="decimal" value="${st.priceStep}">
      <label>Standard-Ort Kauf</label><select id="sLoc">${locOptions(st.defaultLoc)}</select>
      <label>Standard-Ort Verkauf</label><select id="sSellLoc">${locOptions(st.sellLoc)}</select>
      ${C.LOCS.filter(l => l !== 'Coinomi').map(l => `<label>Gebühr ${l} (%)</label><input data-fee="${l}" inputmode="decimal" value="${String(st.feeRates[l]).replace('.', ',')}">`).join('')}
      <button class="b p" id="bSaveSet">Speichern</button></div>

      <div class="card"><h2>Daten</h2>
      <div class="mut sm">Alles liegt nur in diesem Browser auf deinem Handy. Kein Server, kein Konto.</div>
      <button class="b w danger" id="bWipe">Alle Daten löschen</button></div>`;
  }
  function coinDiffBtn() {
    const st = S.settings; if (st.coinomiBalance === null || st.coinomiBalance === undefined || st.coinomiBalance === '') return '';
    const d = (R.perLoc.Coinomi ? R.perLoc.Coinomi.btc : 0) - st.coinomiBalance;
    if (d <= 1e-8) return '';
    return `<button class="b w" onclick="APP.bookDiff(${d})">Differenz ${fBtc(d)} BTC als Abgang ausbuchen</button>
      <div class="mut sm" style="margin-top:4px">Bucht die fehlenden BTC bei Coinomi als Abgang ohne Erlös aus (z. B. Netzwerkgebühren), die ältesten zuerst. Lässt sich im Verlauf wieder löschen.</div>`;
  }
  function bookDiff(d) {
    if (!confirm(fBtc(d) + ' BTC bei Coinomi als Abgang ausbuchen?')) return;
    addTx({ type: 'fee', loc: 'Coinomi', btc: Math.round(d * 1e8) / 1e8, date: new Date().toISOString(), keep: true, note: 'Abgleich Coinomi' });
    toast('Ausgebucht'); render();
  }
  function bindMore() {
    const $ = id => document.getElementById(id);
    $('bImport').onclick = () => $('fileCsv').click();
    $('bRestore').onclick = () => $('fileBackup').click();
    $('bSaveSet').onclick = () => {
      const st = S.settings;
      st.defaultAmount = parseNum($('sAmt').value) || 100;
      st.priceStep = parseNum($('sStep').value) || 50;
      st.defaultLoc = $('sLoc').value; st.sellLoc = $('sSellLoc').value;
      document.querySelectorAll('[data-fee]').forEach(i => { st.feeRates[i.dataset.fee] = parseNum(i.value) || 0; });
      const c = $('sCoin').value.trim();
      st.coinomiBalance = c === '' ? null : parseNum(c);
      save(); toast('Gespeichert'); render();
    };
    $('bWipe').onclick = () => {
      if (!confirm('Wirklich ALLE Daten auf diesem Gerät löschen? Mach vorher ein Backup.')) return;
      localStorage.removeItem(KEY); S = load(); render();
    };
  }

  document.getElementById('fileCsv').onchange = async e => {
    const files = [...e.target.files]; e.target.value = '';
    let added = 0, dup = 0, errs = [];
    const existing = new Set(S.txs.map(t => t.id));
    const fresh = [];
    for (const f of files) {
      try {
        const r = C.parseAny(await f.text());
        r.txs.forEach(t => { if (existing.has(t.id)) dup++; else { existing.add(t.id); fresh.push(t); added++; } });
      } catch (err) { errs.push(f.name + ': ' + err.message); }
    }
    if (fresh.length) {
      toast('Rechne Kurse um…', 1500);
      await resolveFx(fresh);
      S.txs = S.txs.concat(fresh); save();
    }
    render();
    toast(`${added} neu, ${dup} schon vorhanden${errs.length ? '. Fehler: ' + errs.join('; ') : ''}`, 5000);
  };

  // Backup
  async function backup() {
    const data = JSON.stringify({ app: 'portfolio', version: 1, exported: new Date().toISOString(), txs: S.txs, settings: S.settings }, null, 1);
    const name = 'portfolio-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    const file = new File([data], name, { type: 'application/json' });
    let ok = false;
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); ok = true; } catch (e) { if (e.name === 'AbortError') return; }
    }
    if (!ok) {
      const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast('Datei heruntergeladen. Bitte nach Google Drive hochladen.', 4500);
    }
    S.lastBackup = Date.now(); save(); render();
  }
  document.getElementById('fileBackup').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d.app !== 'portfolio' || !Array.isArray(d.txs)) throw new Error('keine Backup-Datei dieser App');
      if (!confirm(`Backup vom ${fDate(d.exported)} mit ${d.txs.length} Einträgen laden? Die aktuellen Daten auf dem Gerät werden ersetzt.`)) return;
      S.txs = d.txs; S.settings = Object.assign({}, DEFAULTS, d.settings || {}); save(); render(); toast('Backup geladen');
    } catch (err) { toast('Fehler: ' + err.message, 4000); }
  };

  // ---------- News ----------
  // Die Meldungen sammelt eine GitHub Action (tools/fetch-news.js), die App liest nur die fertige Datei.
  const N = window.News, NKEY = 'pf.news';
  const NEWS_URL = 'https://raw.githubusercontent.com/bufrgit/portfolio/news-data/news.json';
  let news = null, newsAt = 0, newsErr = false, newsLoading = false, newsAll = false, newsLimit = 15;
  let hours = [], hoursAt = 0;
  const newsOpen = new Set();
  try { news = JSON.parse(localStorage.getItem(NKEY)); } catch (e) { news = null; }
  async function fetchHours() {
    try {
      const j = await fetchJSON('https://api.kraken.com/0/public/OHLC?pair=XBTEUR&interval=60');
      const rows = Object.values(j.result).find(Array.isArray);
      return rows.map(c => [Math.min(c[0] * 1000 + N.HOUR, Date.now()), parseFloat(c[4])]);
    } catch (e) { return (await fetchJSON('https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=eur&days=30')).prices; }
  }
  async function loadNews() {
    const now = Date.now(), wantNews = now - newsAt > 5 * 6e4, wantHours = now - hoursAt > 10 * 6e4;
    if (newsLoading || (!wantNews && !wantHours)) return;
    newsLoading = true;
    await Promise.all([
      wantNews && fetchJSON(NEWS_URL).then(d => {
        if (!Array.isArray(d.items)) throw new Error('Format');
        news = d; newsErr = false;
        try { localStorage.setItem(NKEY, JSON.stringify({ updated: d.updated, items: d.items.slice(0, 150) })); } catch (e) { /* voll */ }
      }).catch(() => { newsErr = true; }).then(() => { newsAt = Date.now(); }),
      wantHours && fetchHours().then(h => { hours = h; }).catch(() => { /* ohne Kursdaten weiter */ }).then(() => { hoursAt = Date.now(); })
    ]);
    newsLoading = false;
    if (view === 'news') render();
  }
  const fMove = v => (v >= 0 ? '+' : '−') + Math.abs(v).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';
  function fAgo(t) {
    const m = Math.max(0, Math.round((Date.now() - t) / 6e4));
    if (m < 60) return 'vor ' + m + ' min';
    if (m < 24 * 60) return 'vor ' + Math.round(m / 60) + ' Std.';
    return new Date(t).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) + ', ' + new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }
  function newsRow(i, teaser) {
    if (!/^https:\/\//.test(i.url)) return '';
    return `<a class="news" href="${esc(i.url)}" target="_blank" rel="noopener noreferrer"><div>${esc(i.title)}</div>
      ${teaser && i.teaser ? `<div class="mut sm">${esc(i.teaser)}</div>` : ''}
      <div class="mut sm"><b>${esc(i.src)}</b> · ${fAgo(i.t)}${i.lang === 'en' ? ' · Englisch' : ''}</div></a>`;
  }
  function causeBlock(c) {
    if (!c.items.length) return '<div class="mut sm" style="margin-top:8px">Dazu gibt es in den Quellen keine eindeutige Meldung.</div>';
    return (c.topics.length ? `<div style="margin-top:8px"><span class="mut sm">Häufig genannt:</span> ${c.topics.map(t => `<span class="pill">${esc(t)}</span>`).join(' ')}</div>` : '') + c.items.map(i => newsRow(i)).join('');
  }
  function vNews() {
    const items = news ? news.items : [], now = Date.now();
    const ch = N.change24h(hours, now, price && now - priceTime < N.HOUR ? price : null);
    let h = '<div class="card"><h2>Bitcoin in 24 Stunden</h2>';
    if (!ch) h += `<div class="mut">${newsLoading || !hoursAt ? 'Kurs wird geladen…' : 'Keine Kursdaten verfügbar'}</div>`;
    else {
      h += `<div class="big ${sign(ch.pct)}">${fMove(ch.pct)}</div><div class="mut sm">${fEur(ch.from, 0)} → ${fEur(ch.to, 0)}</div>`;
      if (Math.abs(ch.pct) >= N.MOVE_PCT) h += `<div style="margin-top:12px"><b>Mögliche Auslöser</b></div>` + (news ? causeBlock(N.causes(items, now - 30 * N.HOUR, now, ch.pct)) : '');
      else h += `<div class="mut sm" style="margin-top:8px">Keine größere Bewegung. Ab ${N.MOVE_PCT} % stehen hier mögliche Auslöser.</div>`;
    }
    h += '</div>';

    const days = news ? N.bigDays(hours, now) : [];
    if (days.length) {
      h += '<div class="card"><h2>Größere Bewegungen, letzte 30 Tage</h2>';
      days.forEach(d => {
        // Meldungen vom Vorabend bis zum Mittag danach, weil Artikel oft erst später erscheinen
        const c = N.causes(items, d.start - 6 * N.HOUR, d.end + 12 * N.HOUR, d.pct);
        h += `<details data-day="${d.start}" ${newsOpen.has(String(d.start)) ? 'open' : ''}><summary><span>${new Date(d.start).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })}<span class="mut sm" style="display:block">${c.topics.length ? esc(c.topics.slice(0, 2).join(', ')) : c.items.length ? 'Artikel dazu' : 'kein klarer Auslöser'}</span></span><b class="${sign(d.pct)}">${fMove(d.pct)}</b></summary>${causeBlock(c)}</details>`;
      });
      h += '</div>';
    }

    h += `<div class="card"><h2>Nachrichten</h2><div class="seg">${[[false, 'Wichtig'], [true, 'Alle']].map(([k, l]) => `<button data-all="${k ? 1 : ''}" class="${k === newsAll ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    if (!news) h += `<div class="mut" style="padding:14px 0">${newsErr ? 'Nachrichten sind gerade nicht erreichbar.' : 'Nachrichten werden geladen…'}</div>`;
    else {
      const list = newsAll ? items : items.filter(N.important);
      h += list.slice(0, newsLimit).map(i => newsRow(i, true)).join('') || '<div class="mut" style="padding:14px 0">Keine Meldungen.</div>';
      if (list.length > newsLimit) h += '<button class="b w" id="nMore">Mehr anzeigen</button>';
    }
    h += '</div>';
    if (news) h += `<div class="mut sm" style="padding:0 4px">Stand: ${fAgo(news.updated)}${newsErr ? ' (offline)' : ''}${now - news.updated > 12 * N.HOUR ? '. <span class="neg">Die Nachrichten wurden länger nicht aktualisiert.</span>' : ''}</div>`;
    return h + '<div class="mut sm" style="padding:4px">Die Auslöser ordnet die App automatisch anhand von Zeitpunkt und Schlagzeilen zu. Sie sind Hinweise, kein Beweis für die Ursache.</div>';
  }
  function bindNews() {
    document.querySelectorAll('[data-all]').forEach(b => { b.onclick = () => { newsAll = !!b.dataset.all; newsLimit = 15; render(); }; });
    document.querySelectorAll('[data-day]').forEach(d => { d.ontoggle = () => { if (d.open) newsOpen.add(d.dataset.day); else newsOpen.delete(d.dataset.day); }; });
    const m = document.getElementById('nMore'); if (m) m.onclick = () => { newsLimit += 15; render(); };
  }

  window.APP = { go, backup, bookDiff, range: r => { chartRange = r; render(); }, mode: m => { chartMode = m; S.settings.overviewMode = m; save(); render(); }, lotFilter: l => { lotFilter = l; render(); }, toggleDust: () => { showDust = !showDust; render(); } };

  render();
  fetchPrice().then(() => { if (view === 'overview' || view === 'lots' || view === 'news') render(); });
  setInterval(() => { if (document.visibilityState === 'visible') fetchPrice().then(() => { if (view === 'overview') render(); }); }, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') fetchPrice().then(() => { if (view !== 'add') render(); }); });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
