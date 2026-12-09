/* Portfolio – Kernlogik (Parser + FIFO-Engine). Läuft im Browser und in Node. */
(function (root) {
  'use strict';

  const LOCS = ['BSDEX', 'Bitpanda', 'Kraken', 'Coinomi'];
  const HUB = 'Coinomi'; // Ziel/Quelle für Transfers ohne Gegenstück
  const EPS = 1e-9;

  // ---------- CSV ----------
  function parseCSV(text) {
    const rows = [];
    let row = [], field = '', q = false;
    text = text.replace(/^﻿/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
        } else field += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.length > 1 || (r[0] || '').trim() !== '');
  }

  function toObjects(rows, headerIdx) {
    const h = rows[headerIdx].map(s => s.trim());
    return rows.slice(headerIdx + 1).map(r => {
      const o = {};
      h.forEach((k, i) => { o[k] = (r[i] || '').trim(); });
      return o;
    });
  }

  const num = s => {
    if (s === undefined || s === null) return 0;
    s = String(s).trim();
    if (s === '' || s === '-') return 0;
    const n = parseFloat(s);
    return isFinite(n) ? n : 0;
  };
  const isBTC = a => /^(X?XBT|BTC)(\.[A-Z])?$/i.test(String(a).trim()) && !/^(BTC|XBT)\.S$/i.test(a);

  function detect(text) {
    const head = text.slice(0, 3000);
    if (/"?txid"?,"?refid"?,"?time"?/.test(head)) return 'kraken';
    if (/Transaction ID"?,\s*Timestamp,\s*"?Transaction Type/.test(head)) return 'bitpanda';
    if (/^﻿?ID,Typ,Ausf/m.test(head)) return 'bsdex';
    return null;
  }

  // ---------- Kraken (Ledger-Export) ----------
  function parseKraken(text) {
    const rows = parseCSV(text);
    const data = toObjects(rows, 0);
    const byRef = {};
    data.forEach(r => { (byRef[r.refid] = byRef[r.refid] || []).push(r); });
    const out = [], skipped = [];
    data.forEach(r => {
      if (!isBTC(r.asset)) return;
      const date = new Date(r.time.replace(' ', 'T') + 'Z').toISOString();
      const amt = num(r.amount), fee = num(r.fee), usd = Math.abs(num(r.amountusd));
      const base = { id: 'kraken:' + r.txid, src: 'kraken', loc: 'Kraken', date, ref: r.refid };
      const others = (byRef[r.refid] || []).filter(o => o !== r);
      const eurLeg = others.find(o => o.asset === 'EUR' || o.asset === 'ZEUR');
      const otherLeg = others.find(o => !isBTC(o.asset));
      const t = r.type, st = r.subtype;
      if (t === 'trade' || t === 'receive' || t === 'spend') {
        if (amt > 0) {
          const tx = Object.assign(base, { type: 'buy', btc: amt - fee });
          if (eurLeg) tx.eur = Math.abs(num(eurLeg.amount)) + num(eurLeg.fee);
          else { tx.usd = usd; tx.note = 'Tausch gegen ' + (otherLeg ? otherLeg.asset : '?'); }
          out.push(tx);
        } else if (amt < 0) {
          const tx = Object.assign(base, { type: 'sell', btc: -amt + fee });
          if (eurLeg) tx.eur = num(eurLeg.amount) - num(eurLeg.fee);
          else { tx.usd = usd; tx.note = 'Tausch in ' + (otherLeg ? otherLeg.asset : '?'); }
          out.push(tx);
        }
      } else if (t === 'withdrawal') {
        out.push(Object.assign(base, { type: 'out', btc: Math.abs(amt), feeBtc: fee }));
      } else if (t === 'deposit') {
        out.push(Object.assign(base, { type: 'in', btc: amt - fee }));
      } else if ((t === 'earn' && st === 'reward') || t === 'staking' || t === 'dividend' ||
                 (t === 'transfer' && amt > 0 && !/staking|spot|futures/.test(st))) {
        if (amt - fee > 0) out.push(Object.assign(base, { type: 'income', btc: amt - fee, usd, note: t === 'earn' ? 'Earn-Reward' : t }));
      } else if (t === 'earn' || t === 'transfer') {
        // interne Umbuchungen (Spot <-> Earn) – keine Wirkung
      } else skipped.push(r.txid + ' ' + t);
    });
    return { txs: out, skipped };
  }

  // ---------- Bitpanda ----------
  function parseBitpanda(text) {
    const rows = parseCSV(text);
    const hi = rows.findIndex(r => (r[0] || '').trim() === 'Transaction ID');
    if (hi < 0) throw new Error('Bitpanda-Header nicht gefunden');
    const out = [], skipped = [];
    toObjects(rows, hi).forEach(r => {
      if (!isBTC(r.Asset)) return;
      const btc = num(r['Amount Asset']);
      const eur = r.Fiat === 'EUR' ? num(r['Amount Fiat']) : undefined;
      const base = { id: 'bitpanda:' + r['Transaction ID'], src: 'bitpanda', loc: 'Bitpanda', date: new Date(r.Timestamp).toISOString() };
      const typ = r['Transaction Type'], dir = r['In/Out'];
      const feeBtc = r['Fee asset'] === 'BTC' ? num(r.Fee) : 0;
      if (typ === 'buy') out.push(Object.assign(base, { type: 'buy', btc, eur }));
      else if (typ === 'sell') out.push(Object.assign(base, { type: 'sell', btc, eur }));
      else if (typ === 'deposit') out.push(Object.assign(base, { type: 'in', btc }));
      else if (typ === 'withdrawal') out.push(Object.assign(base, { type: 'out', btc, feeBtc }));
      else if (typ === 'transfer' && dir === 'incoming') out.push(Object.assign(base, { type: 'income', btc, eur, note: 'Bitpanda-Transfer/Bonus' }));
      else skipped.push(r['Transaction ID'] + ' ' + typ);
    });
    return { txs: out, skipped };
  }

  // ---------- BSDEX (Transaktionshistorie) ----------
  function parseBsdex(text) {
    const rows = parseCSV(text);
    const out = [], skipped = [];
    toObjects(rows, 0).forEach(r => {
      const d = r['Ausführung'] || r['Ausfuehrung'];
      if (!d) return;
      const date = new Date(d.replace(' ', 'T').replace(' +0000', 'Z').replace(/ ([+-]\d\d)(\d\d)$/, '$1:$2')).toISOString();
      const inAmt = num(r['eingehender Betrag']), inA = r['eingehendes Asset'];
      const outAmt = num(r['ausgehender Betrag']), outA = r['ausgehendes Asset'];
      const fee = num(r['Transaktionsentgelt']), feeCur = r['Entgeltwährung'];
      const base = { id: 'bsdex:' + r.ID, src: 'bsdex', loc: 'BSDEX', date };
      const typ = r.Typ;
      if (typ === 'buy' && isBTC(inA)) {
        out.push(Object.assign(base, { type: 'buy', btc: inAmt - (feeCur === 'BTC' ? fee : 0), eur: outAmt + (feeCur === 'EUR' ? fee : 0), feeEur: feeCur === 'EUR' ? fee : 0 }));
      } else if (typ === 'sell' && isBTC(outA)) {
        out.push(Object.assign(base, { type: 'sell', btc: outAmt + (feeCur === 'BTC' ? fee : 0), eur: inAmt - (feeCur === 'EUR' ? fee : 0), feeEur: feeCur === 'EUR' ? fee : 0 }));
      } else if (typ === 'deposit' && isBTC(inA)) {
        out.push(Object.assign(base, { type: 'in', btc: inAmt }));
      } else if (typ === 'withdrawal' && isBTC(outA)) {
        out.push(Object.assign(base, { type: 'out', btc: outAmt, feeBtc: feeCur === 'BTC' ? fee : 0 }));
      } else if (isBTC(inA) || isBTC(outA)) skipped.push(r.ID + ' ' + typ);
    });
    return { txs: out, skipped };
  }

  function parseAny(text) {
    const kind = detect(text);
    if (kind === 'kraken') return Object.assign({ kind }, parseKraken(text));
    if (kind === 'bitpanda') return Object.assign({ kind }, parseBitpanda(text));
    if (kind === 'bsdex') return Object.assign({ kind }, parseBsdex(text));
    throw new Error('Dateiformat nicht erkannt (erwartet: Kraken-Ledger, Bitpanda- oder BSDEX-CSV)');
  }

  // ---------- Hilfen ----------
  function taxFreeFrom(iso) {
    // §23 EStG: steuerfrei, wenn mehr als ein Jahr gehalten → ab Jahrestag + 1 Tag (lokales Datum)
    const d = new Date(iso);
    const f = new Date(d.getFullYear() + 1, d.getMonth(), d.getDate() + 1);
    return f;
  }
  const dayKey = iso => { const d = new Date(iso); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); };

  // Manuelle Einträge eines Ortes gelten als "durch Import ersetzt", sobald ein Import
  // dieses Ortes bis zu diesem Tag (oder später) reicht.
  function supersededSet(txs) {
    const maxImported = {};
    txs.forEach(t => {
      if (t.src !== 'manual') { const k = dayKey(t.date); if (!maxImported[t.loc] || k > maxImported[t.loc]) maxImported[t.loc] = k; }
    });
    const s = new Set();
    txs.forEach(t => {
      if (t.src !== 'manual' || t.keep) return;
      const k = dayKey(t.date);
      if ([t.loc, t.to].some(l => l && maxImported[l] && k <= maxImported[l])) s.add(t.id);
    });
    return s;
  }

  // ---------- Engine ----------
  function compute(allTxs, opts) {
    opts = opts || {};
    const now = opts.now ? new Date(opts.now) : new Date();
    const superseded = supersededSet(allTxs);
    const txs = allTxs.filter(t => !superseded.has(t.id) && !t.ignored)
      .slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.type === 'out' ? -1 : 1));
    const warnings = [];

    // Transfers zuordnen
    const outs = txs.filter(t => t.type === 'out');
    const ins = txs.filter(t => t.type === 'in');
    const destOf = {}, matchedIn = new Set(), srcOf = {};
    ins.forEach(i => {
      let best = null, bestDiff = Infinity;
      outs.forEach(o => {
        if (destOf[o.id] || o.loc === i.loc) return;
        const dt = (new Date(i.date) - new Date(o.date)) / 864e5;
        if (dt < -1 || dt > 30) return;
        const diff = Math.abs(o.btc - i.btc);
        if (diff <= Math.max(0.0005, o.btc * 0.01) && diff < bestDiff) { best = o; bestDiff = diff; }
      });
      if (best) { destOf[best.id] = i.loc; matchedIn.add(i.id); srcOf[i.id] = best.loc; }
    });

    const lots = {}; LOCS.forEach(l => { lots[l] = []; });
    const timeline = [];
    const sales = [];
    let lotSeq = 0;
    // Geldfluss-Summen für das Gesamtbild (unabhängig von FIFO)
    const flow = { invested: 0, proceeds: 0, buys: 0, sells: 0, incomeEur: 0, incomeBtc: 0, missingEur: 0 };

    function take(loc, amount) {
      const arr = lots[loc] || (lots[loc] = []);
      const pieces = [];
      let need = amount;
      while (need > EPS && arr.length) {
        const lot = arr[0];
        const q = Math.min(lot.btc, need);
        pieces.push(Object.assign({}, lot, { btc: q }));
        lot.btc -= q; need -= q;
        if (lot.btc <= EPS) arr.shift();
      }
      return { pieces, missing: need > 1e-8 ? need : 0 };
    }
    function put(loc, pieces) {
      const arr = lots[loc] || (lots[loc] = []);
      pieces.forEach(p => arr.push(p));
      arr.sort((a, b) => a.acq < b.acq ? -1 : a.acq > b.acq ? 1 : a.seq - b.seq);
    }
    function newLot(t, btc, cpb, extra) {
      return Object.assign({ seq: ++lotSeq, acq: t.date, btc, cpb, origLoc: t.loc, srcId: t.id, kind: t.type }, extra || {});
    }
    const eurOf = t => (t.eur !== undefined && t.eur !== null && isFinite(t.eur)) ? t.eur : null;

    txs.forEach(t => {
      if (t.type === 'buy' || t.type === 'income') {
        const e = eurOf(t);
        if (e === null) warnings.push({ id: t.id, msg: 'Kein EUR-Wert für Zugang am ' + t.date.slice(0, 10) + ' (' + t.loc + ')' });
        put(t.loc, [newLot(t, t.btc, e === null ? null : e / t.btc, { estimated: !!t.eurEstimated })]);
        if (e === null) flow.missingEur++;
        else if (t.type === 'buy') { flow.invested += e; flow.buys++; }
        else { flow.incomeEur += e; flow.incomeBtc += t.btc; }
      } else if (t.type === 'sell') {
        const r = take(t.loc, t.btc);
        if (r.missing) {
          warnings.push({ id: t.id, msg: 'Verkauf ' + t.date.slice(0, 10) + ' bei ' + t.loc + ': ' + r.missing.toFixed(8) + ' BTC ohne Bestand' });
          r.pieces.push({ seq: ++lotSeq, acq: t.date, btc: r.missing, cpb: null, unknown: true });
        }
        const proceeds = eurOf(t);
        if (proceeds === null) flow.missingEur++; else { flow.proceeds += proceeds; flow.sells++; }
        const sd = new Date(t.date);
        const parts = r.pieces.map(p => {
          const share = p.btc / t.btc;
          const cost = p.cpb === null ? null : p.cpb * p.btc;
          const pr = proceeds === null ? null : proceeds * share;
          const free = taxFreeFrom(p.acq) <= sd && !p.unknown;
          return { acq: p.acq, srcId: p.srcId, cpb: p.cpb, btc: p.btc, cost, proceeds: pr, gain: (cost === null || pr === null) ? null : pr - cost, taxFree: free };
        });
        const taxable = parts.filter(p => !p.taxFree);
        sales.push({
          id: t.id, date: t.date, loc: t.loc, btc: t.btc, proceeds, parts,
          gainTaxable: taxable.reduce((s, p) => s + (p.gain || 0), 0),
          gainFree: parts.filter(p => p.taxFree).reduce((s, p) => s + (p.gain || 0), 0),
          btcTaxable: taxable.reduce((s, p) => s + p.btc, 0)
        });
      } else if (t.type === 'out') {
        const dest = destOf[t.id] || t.to || HUB;
        const r = take(t.loc, t.btc + (t.feeBtc || 0));
        if (r.missing) warnings.push({ id: t.id, msg: 'Auszahlung ' + t.date.slice(0, 10) + ' bei ' + t.loc + ': ' + r.missing.toFixed(8) + ' BTC ohne Bestand' });
        // Netzwerkgebühr verbraucht die jüngsten der entnommenen Teile nicht – FIFO: Gebühr zuletzt abziehen
        let fee = t.feeBtc || 0;
        for (let k = r.pieces.length - 1; k >= 0 && fee > EPS; k--) {
          const q = Math.min(r.pieces[k].btc, fee); r.pieces[k].btc -= q; fee -= q;
        }
        if (dest !== t.loc) put(dest, r.pieces.filter(p => p.btc > EPS));
        else put(t.loc, r.pieces.filter(p => p.btc > EPS));
      } else if (t.type === 'fee') { // Abgang ohne Erlös (Netzwerkgebühren, Korrektur)
        const r = take(t.loc, t.btc);
        if (r.missing) warnings.push({ id: t.id, msg: 'Abgang ' + t.date.slice(0, 10) + ' bei ' + t.loc + ': ' + r.missing.toFixed(8) + ' BTC ohne Bestand' });
      } else if (t.type === 'transfer') { // manuell: from loc -> to
        const r = take(t.loc, t.btc + (t.feeBtc || 0));
        if (r.missing) warnings.push({ id: t.id, msg: 'Transfer ' + t.date.slice(0, 10) + ': ' + r.missing.toFixed(8) + ' BTC fehlen bei ' + t.loc });
        let fee = t.feeBtc || 0;
        for (let k = r.pieces.length - 1; k >= 0 && fee > EPS; k--) {
          const q = Math.min(r.pieces[k].btc, fee); r.pieces[k].btc -= q; fee -= q;
        }
        put(t.to, r.pieces.filter(p => p.btc > EPS));
      } else if (t.type === 'in') {
        if (matchedIn.has(t.id)) return;
        const from = t.from || HUB;
        const r = take(from, t.btc);
        if (r.missing) {
          warnings.push({ id: t.id, msg: 'Einzahlung ' + t.date.slice(0, 10) + ' bei ' + t.loc + ': Herkunft von ' + r.missing.toFixed(8) + ' BTC unbekannt (Kaufdatum = Einzahlungsdatum angenommen)' });
          r.pieces.push(newLot(t, r.missing, null, { unknown: true }));
        }
        put(t.loc, r.pieces);
      }
      if (opts.timeline) {
        let b = 0, c = 0;
        Object.keys(lots).forEach(l => lots[l].forEach(x => { b += x.btc; if (x.cpb !== null) c += x.cpb * x.btc; }));
        timeline.push({ t: +new Date(t.date), btc: b, cost: c, inv: flow.invested, proc: flow.proceeds });
      }
    });

    // Offene Lose
    const today = now;
    const openLots = [];
    Object.keys(lots).forEach(loc => lots[loc].forEach(l => {
      if (l.btc > 1e-10) {
        const ff = taxFreeFrom(l.acq);
        openLots.push(Object.assign({}, l, { loc, freeFrom: ff.toISOString(), taxFree: ff <= today }));
      }
    }));
    openLots.sort((a, b) => a.acq < b.acq ? -1 : 1);

    const perLoc = {};
    Object.keys(lots).forEach(loc => {
      const ls = openLots.filter(l => l.loc === loc);
      perLoc[loc] = {
        btc: ls.reduce((s, l) => s + l.btc, 0),
        cost: ls.reduce((s, l) => s + (l.cpb === null ? 0 : l.cpb * l.btc), 0),
        btcFree: ls.filter(l => l.taxFree).reduce((s, l) => s + l.btc, 0),
        unknownBtc: ls.filter(l => l.cpb === null).reduce((s, l) => s + l.btc, 0)
      };
    });

    const costOpen = openLots.reduce((s, l) => s + (l.cpb === null ? 0 : l.cpb * l.btc), 0);
    const realized = sales.reduce((s, x) => s + x.parts.reduce((a, p) => a + (p.gain || 0), 0), 0);
    const summary = Object.assign(flow, { btc: openLots.reduce((s, l) => s + l.btc, 0), costOpen, realized });

    return { lots: openLots, perLoc, sales, summary, warnings, superseded, matchedIn, destOf, srcOf, txs, timeline };
  }

  // Schnellkauf: Betrag inkl. Gebühr → Gebühr und BTC
  function quickBuy(amountEur, price, feeRate) {
    const fee = Math.round(amountEur * feeRate / (1 + feeRate) * 100) / 100;
    const net = amountEur - fee;
    return { fee, net, btc: Math.floor(net / price * 1e8) / 1e8 };
  }

  // Gesamtbild: alles, was je investiert wurde, gegen Verkaufserlöse + heutigen Bestandswert
  function overall(summary, price) {
    const s = summary;
    const value = price ? s.btc * price : null;
    const total = value === null ? null : value + s.proceeds;
    const pl = total === null ? null : total - s.invested;
    const unrealized = value === null ? null : value - s.costOpen;
    return {
      invested: s.invested, proceeds: s.proceeds, value, total, pl,
      pct: pl === null || !s.invested ? null : pl / s.invested * 100,
      netInvested: s.invested - s.proceeds,
      realized: s.realized, unrealized,
      // Rewards (Einstand = Wert bei Zufluss, aber kein eigenes Geld) und Abgänge ohne Erlös
      other: pl === null ? null : pl - s.realized - unrealized
    };
  }

  // Performance eines einzelnen Eintrags (Kauf/Reward: was aus diesen BTC wurde; Verkauf: FIFO-Ergebnis)
  function tradeDetail(R, id, price, now) {
    now = now ? new Date(now) : new Date();
    const t = R.txs.find(x => x.id === id);
    if (!t) return null;
    const DAY = 864e5;
    if (t.type === 'buy' || t.type === 'income') {
      const cost = (t.eur !== undefined && t.eur !== null && isFinite(t.eur)) ? t.eur : null;
      const cpb = cost === null || !t.btc ? null : cost / t.btc;
      const held = R.lots.filter(l => l.srcId === id).map(l => ({ loc: l.loc, btc: l.btc, taxFree: l.taxFree, freeFrom: l.freeFrom }));
      const sold = [];
      R.sales.forEach(s => s.parts.forEach(p => { if (p.srcId === id) sold.push({ saleId: s.id, date: s.date, loc: s.loc, btc: p.btc, proceeds: p.proceeds, cost: p.cost, gain: p.gain, taxFree: p.taxFree }); }));
      const heldBtc = held.reduce((a, l) => a + l.btc, 0);
      const soldBtc = sold.reduce((a, p) => a + p.btc, 0);
      const soldProceeds = sold.some(p => p.proceeds === null) ? null : sold.reduce((a, p) => a + p.proceeds, 0);
      const goneBtc = Math.max(0, t.btc - heldBtc - soldBtc);
      const value = price ? heldBtc * price : null;
      const basis = cpb === null ? null : cpb * (heldBtc + soldBtc);
      const pl = basis === null || value === null || soldProceeds === null ? null : value + soldProceeds - basis;
      const lastSale = sold.length ? sold[sold.length - 1].date : null;
      const end = heldBtc > 1e-10 || !lastSale ? now : new Date(lastSale);
      return {
        kind: 'buy', t, cost, cpb, price, held, sold, heldBtc, soldBtc, soldProceeds, goneBtc, value, basis, pl,
        pct: pl === null || !basis ? null : pl / basis * 100,
        priceChg: cpb && price ? (price / cpb - 1) * 100 : null,
        days: Math.floor((end - new Date(t.date)) / DAY), open: heldBtc > 1e-10,
        freeFrom: taxFreeFrom(t.date).toISOString(), taxFree: taxFreeFrom(t.date) <= now
      };
    }
    if (t.type === 'sell') {
      const s = R.sales.find(x => x.id === id);
      if (!s) return { kind: 'other', t };
      const known = s.parts.every(p => p.cost !== null);
      const cost = known ? s.parts.reduce((a, p) => a + p.cost, 0) : null;
      const pl = cost === null || s.proceeds === null ? null : s.proceeds - cost;
      const sd = new Date(s.date);
      const parts = s.parts.map(p => Object.assign({}, p, { days: Math.floor((sd - new Date(p.acq)) / DAY) }));
      const avgDays = s.btc ? parts.reduce((a, p) => a + p.days * p.btc, 0) / s.btc : 0;
      return {
        kind: 'sell', t, sale: s, parts, cost, pl, proceeds: s.proceeds,
        pct: pl === null || !cost ? null : pl / cost * 100,
        sellPrice: s.proceeds === null ? null : s.proceeds / s.btc,
        avgBuyPrice: cost === null ? null : cost / s.btc,
        avgDays, valueToday: price ? s.btc * price : null
      };
    }
    return { kind: 'other', t };
  }

  const api = { LOCS, HUB, parseCSV, detect, parseKraken, parseBitpanda, parseBsdex, parseAny, compute, overall, tradeDetail, quickBuy, taxFreeFrom, supersededSet };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Core = api;
})(typeof self !== 'undefined' ? self : this);
