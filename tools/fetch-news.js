/* Holt RSS-Feeds und schreibt news.json. Läuft in GitHub Actions, ohne Abhängigkeiten.
   Aufruf: node tools/fetch-news.js <alte news.json oder "-"> <neue news.json> */
'use strict';
const fs = require('fs');
const News = require('../news.js');

const KEEP_DAYS = 45, MAX_ITEMS = 1200;
const FEEDS = [
  { src: 'BTC-ECHO', lang: 'de', host: 'btc-echo.de', url: 'https://www.btc-echo.de/feed/', backfill: 13 },
  { src: 'Blocktrainer', lang: 'de', host: 'blocktrainer.de', url: 'https://www.blocktrainer.de/feed' },
  { src: 'Handelsblatt', lang: 'de', host: 'handelsblatt.com', url: 'https://feeds.cms.handelsblatt.com/finanzen' },
  { src: 'Cointelegraph', lang: 'en', host: 'cointelegraph.com', url: 'https://cointelegraph.com/rss/tag/bitcoin' },
  { src: 'The Block', lang: 'en', host: 'theblock.co', url: 'https://www.theblock.co/rss.xml' },
  { src: 'Decrypt', lang: 'en', host: 'decrypt.co', url: 'https://decrypt.co/feed' },
  { src: 'US-Notenbank', lang: 'en', host: 'federalreserve.gov', url: 'https://www.federalreserve.gov/feeds/press_monetary.xml' },
  { src: 'EZB', lang: 'en', host: 'ecb.europa.eu', url: 'https://www.ecb.europa.eu/rss/press.html' }
];

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', euro: '€', bdquo: '„', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’' };
const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return e in NAMED ? NAMED[e] : m;
  const c = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : '';
});
function clean(raw) {
  let s = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  for (let i = 0; i < 2; i++) s = decode(s).replace(/<(?:script|style)[\s\S]*?<\/(?:script|style)>/gi, ' ').replace(/<\/?[a-z][^>]*>/gi, ' ');
  return s.replace(/\s+/g, ' ').trim();
}
const shorten = (s, n) => s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, '') + ' …';

function parseFeed(xml, feed) {
  const out = [];
  for (const m of xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/g)) {
    const tag = n => { const r = m[1].match(new RegExp('<' + n + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + n + '>')); return r ? clean(r[1]) : ''; };
    const title = tag('title'), t = Date.parse(tag('pubDate') || tag('dc:date'));
    let u; try { u = new URL(tag('link')); } catch (e) { continue; }
    if (!title || !t || t > Date.now() + 36e5) continue;
    if (u.protocol !== 'https:' || !(u.hostname === feed.host || u.hostname.endsWith('.' + feed.host))) continue;
    [...u.searchParams.keys()].filter(k => /^utm_/.test(k)).forEach(k => u.searchParams.delete(k));
    const it = { t, title: shorten(title, 220), url: u.href, src: feed.src, lang: feed.lang };
    const teaser = shorten(tag('description'), 200);
    if (teaser && teaser !== title) it.teaser = teaser;
    out.push(it);
  }
  return out;
}

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'portfolio-news/1.0 (RSS reader)', Accept: 'application/rss+xml, application/xml, text/xml' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

async function main(oldPath, newPath) {
  // Ein vorhandenes, aber unlesbares Archiv soll den Lauf abbrechen statt überschrieben zu werden
  const old = oldPath === '-' ? { items: [] } : JSON.parse(fs.readFileSync(oldPath, 'utf8'));
  const byUrl = new Map(old.items.map(i => [i.url, i]));
  const feeds = await Promise.all(FEEDS.map(async f => {
    let n = 0;
    const take = xml => { const got = parseFeed(xml, f); got.filter(News.relevant).forEach(i => byUrl.set(i.url, i)); n += got.length; };
    try {
      take(await get(f.url));
      if (!n) throw new Error('keine Einträge');
    } catch (e) { return { src: f.src, ok: false, error: e.message }; }
    if (f.backfill && !old.items.some(i => i.src === f.src)) { // nur beim ersten Lauf: ältere Seiten nachladen
      try { for (let p = 2; p <= f.backfill; p++) { await new Promise(r => setTimeout(r, 1000)); take(await get(f.url + '?paged=' + p)); } } catch (e) { console.log(f.src + ': Nachladen beendet (' + e.message + ')'); }
    }
    return { src: f.src, ok: true, n };
  }));
  feeds.forEach(f => console.log((f.ok ? 'ok    ' : 'FEHLER') + ' ' + f.src + ' ' + (f.ok ? f.n + ' Einträge' : f.error)));
  if (!feeds.some(f => f.ok)) throw new Error('Kein Feed erreichbar');
  const items = [...byUrl.values()].filter(i => i.t > Date.now() - KEEP_DAYS * News.DAY).sort((a, b) => b.t - a.t).slice(0, MAX_ITEMS);
  fs.writeFileSync(newPath, JSON.stringify({ updated: Date.now(), feeds: feeds.map(f => ({ src: f.src, ok: f.ok })), items }));
  console.log(items.length + ' Meldungen gespeichert, davon wichtig: ' + items.filter(News.important).length);
}

module.exports = { parseFeed };
if (require.main === module) main(process.argv[2], process.argv[3]).catch(e => { console.error(e); process.exit(1); });
