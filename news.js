/* Portfolio – News-Logik (Themen, Wichtigkeit, Kursbewegungen, mögliche Auslöser). Läuft im Browser und in Node. */
(function (root) {
  'use strict';

  const DAY = 864e5, HOUR = 36e5;
  const MOVE_PCT = 3; // ab dieser Bewegung (in %) wird nach Auslösern gesucht

  // Wortanfang-Suche, die auch mit Umlauten funktioniert. Ein "$" am Ende verlangt das Wortende.
  const words = list => new RegExp('(?<![\\p{L}\\p{N}])(?:' + list.map(w => w.endsWith('$') ? w.slice(0, -1) + '(?![\\p{L}\\p{N}])' : w).join('|') + ')', 'iu');

  const BTC = words(['bitcoin', 'btc$', 'krypto(?!graf)', 'crypto(?!graph)']);
  const COIN = words(['bitcoin', 'btc$']);
  const FACTORS = [
    ['Notenbanken & Zinsen', words(['fed$', 'federal reserve', 'fomc', 'ezb$', 'ecb$', 'leitzins', 'zins', 'notenbank', 'rate (?:hike|cut|decision)', 'interest rate', 'powell', 'warsh', 'lagarde', 'geldpolitik', 'monetary policy', 'treasury yield', 'bond yield', 'staatsanleihe', 'anleiherendite'])],
    ['Inflation & Konjunktur', words(['inflation', 'cpi$', 'pce$', 'verbraucherpreis', 'arbeitsmarkt', 'jobs report', 'payroll', 'rezession', 'recession', 'konjunktur'])],
    ['ETF-Zu- und Abflüsse', words(['(?:bitcoin|btc|krypto|crypto|spot)[- ]etfs?$', 'etf[- ](?:zufl|abfl|inflow|outflow|flow|nachfrage)'])],
    ['Geopolitik', words(['krieg', 'war$', 'angriff auf', 'strikes? (?:on|against)', 'strikes cuba', 'militär', 'geopoliti', 'global tensions', 'präzisionsschlag', 'iran', 'israel', 'ukraine', 'taiwan', 'kuba', 'cuba', 'waffenruhe', 'ceasefire', 'sanktion', 'sanction'])],
    ['Zölle & Handel', words(['zölle', 'zoll$', 'zollstreit', 'tariff', 'handelsstreit', 'handelskrieg', 'trade (?:war|deal|truce)'])],
    ['Regulierung', words(['regulier', 'regulat', 'sec$', 'cftc$', 'mica$', 'gesetz', 'senat', 'congress', 'kongress', 'bafin', 'verbot', 'steuerreform', 'haltefrist'])],
    ['Große Käufer & Verkäufer', words(['strategy$', 'microstrategy', 'saylor', 'metaplanet', 'blackrock', 'mt\\.? ?gox', 'whale', 'wale$', 'strategische reserve', 'strategic reserve'])],
    ['Liquidationen & Optionen', words(['liquidation', 'liquidierung', 'optionsverfall', 'options expiry', 'short squeeze', 'short-squeeze', 'short sellers', 'short-interesse', 'hebel', 'leverage'])],
    ['Hacks & Sicherheit', words(['hack', 'exploit', 'sicherheitslücke', 'gestohlen', 'stolen', 'quantum', 'quanten'])],
    ['Aktienmärkte', words(['wall street', 'nasdaq', 's&p 500', 'tech-aktien', 'tech stocks', 'chip stocks', 'stocks$', 'aktienmarkt', 'aktienmärkte', 'börsen$'])],
    ['Gewinnmitnahmen', words(['gewinnmitnahme', 'profit[- ]taking'])]
  ];
  const UP = words(['steig', 'stieg', 'kletter', 'spring', 'sprung', 'rall(?:y|ies|ye)', 'erhol', 'anstieg', 'zieht an', 'legt zu', 'zurück über', 'allzeithoch', 'rekordhoch', 'rises?$', 'rising', 'gains$', 'jump', 'surge', 'climb', 'soar', 'rebound', 'reclaim', 'recover', 'tops$', 'taps$', 'all-time high', 'cheer', 'zufl', 'inflow', 'draw$']);
  const DOWN = words(['fällt', 'fiel$', 'fallen$', 'rutsch', 'sinkt', 'sank$', 'abstürz', 'absturz', 'stürzt', 'crash', 'einbruch', 'bricht ein', 'abverkauf', 'schwäch', 'belaste', 'verliert', 'unter druck', 'kursrutsch', 'falls?$', 'fell$', 'drops?$', 'slip', 'slid', 'plunge', 'tumble', 'sell-?off', 'sinks', 'pares', 'downside', 'dump', 'loses steam', 'under pressure']);
  const CAUSAL = words(['warum', 'wegen', 'weil$', 'grund$', 'gründe', 'nach$', 'auslöser', 'treib', 'belaste', 'sorgt für', 'why$', 'as$', 'after$', 'amid$', 'fuels', 'driv', 'due to']);
  const GUESS = words(['prognose', 'könnte', 'kursziel', 'prediction', 'could$', 'forecast', 'would$', 'big questions', 'szenario', '20(?:2[7-9]|[3-9]\\d)']);
  const ALT = words(['xrp', 'ethereum', 'eth$', 'solana', 'dogecoin', 'shiba', 'cardano', 'altcoin', 'zcash', 'memecoin', 'meme coin', 'nft', 'token', 'worldcoin']);
  const OFFICIAL = words(['issues fomc statement', 'monetary policy decisions$']);

  const text = it => it.title + ' ' + (it.teaser || '');
  const topics = it => FACTORS.filter(f => f[1].test(text(it))).map(f => f[0]);
  // Passt eine Meldung überhaupt in den Reiter? (Wirtschaftsmedien liefern auch vieles ohne Bezug.)
  const MACRO = ['Notenbanken & Zinsen', 'Inflation & Konjunktur', 'Zölle & Handel'];
  const relevant = it => BTC.test(text(it)) || FACTORS.some(f => MACRO.includes(f[0]) && f[1].test(it.title));

  // „Wichtig“: Bitcoin bzw. Geldpolitik im Titel plus ein markttreibendes Thema oder eine Kursbewegung
  function important(it) {
    if (OFFICIAL.test(it.title)) return true;
    const t = it.title;
    if (ALT.test(t) && !COIN.test(t)) return false;
    let s = 0;
    if (COIN.test(t)) s += 2; else if (BTC.test(t)) s += 1;
    if (FACTORS.some(f => f[1].test(t))) s += 2;
    if (UP.test(t) || DOWN.test(t)) s += 1;
    if (GUESS.test(t)) s -= 2;
    return s >= 3;
  }

  // Wie gut erklärt eine Meldung eine Bewegung nach oben (dir > 0) oder unten (dir < 0)?
  function causeScore(it, dir) {
    if (OFFICIAL.test(it.title)) return 5;
    const t = it.title, all = text(it);
    if (!BTC.test(all)) return 0;
    const f = topics(it).length;
    const match = (dir > 0 ? UP : DOWN), other = (dir > 0 ? DOWN : UP);
    let s = COIN.test(t) ? 2 : 0;
    if (match.test(t)) s += 3; else if (other.test(t)) s -= 3; else if (match.test(all)) s += 1;
    if (f) s += 1 + Math.min(f, 2);
    if (CAUSAL.test(t)) s += 1;
    if (GUESS.test(t)) s -= 3;
    if (ALT.test(t) && !COIN.test(t)) s -= 4;
    return s;
  }

  // Meldungen im Zeitfenster, beste zuerst, plus die am häufigsten genannten Themen
  function causes(items, from, to, dir, max) {
    const hits = items.filter(i => i.t >= from && i.t <= to).map(i => ({ i, s: causeScore(i, dir) }))
      .filter(x => x.s >= 5).sort((a, b) => b.s - a.s || b.i.t - a.i.t);
    const n = {};
    hits.forEach(h => topics(h.i).forEach(t => { n[t] = (n[t] || 0) + 1; }));
    return {
      items: hits.slice(0, max || 4).map(h => h.i),
      topics: Object.keys(n).sort((a, b) => n[b] - n[a]).slice(0, 3)
    };
  }

  // points: [[ms, preis], …] stündlich, aufsteigend. Letzter Preis höchstens 3 h vor t.
  function priceAt(points, t) {
    let r = null;
    for (const p of points) { if (p[0] > t) break; r = p; }
    return r && t - r[0] <= 3 * HOUR ? r[1] : null;
  }
  function change24h(points, now, price) {
    const a = priceAt(points, now - DAY), b = price || priceAt(points, now);
    return a && b ? { from: a, to: b, pct: (b / a - 1) * 100 } : null;
  }
  // Abgeschlossene Kalendertage (Ortszeit) mit großer Bewegung, neueste zuerst
  function bigDays(points, now, minPct) {
    const out = [], d = new Date(now); d.setHours(0, 0, 0, 0);
    for (let k = 0; k < 31; k++) {
      const end = d.getTime(); d.setDate(d.getDate() - 1); const start = d.getTime();
      const a = priceAt(points, start), b = priceAt(points, end);
      if (!a || !b) continue;
      const pct = (b / a - 1) * 100;
      if (Math.abs(pct) >= (minPct || MOVE_PCT)) out.push({ start, end, from: a, to: b, pct });
    }
    return out;
  }

  const api = { MOVE_PCT, HOUR, DAY, topics, relevant, important, causeScore, causes, change24h, bigDays };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.News = api;
})(typeof self !== 'undefined' ? self : this);
