'use strict';
const test = require('node:test'), assert = require('node:assert');
const N = require('../news.js'), { parseFeed } = require('../tools/fetch-news.js');
const it = (title, t, teaser) => ({ title, t: t || 0, teaser, url: 'https://x/' + title });

test('Auslöser passen zur Richtung der Bewegung', () => {
  const list = [
    it('USA mit „Präzisionsschlag“ gegen Kuba: Geopolitische Spannungen belasten Bitcoin-Kurs'),
    it('Bitcoin, Asian stocks find Christmas cheer in US-China trade truce'),
    it('Bitcoin-Prognose: Kann der Kurs seine Erholung fortsetzen?'),
    it('Hacker zaubert zwei Quadrillionen Dogecoin aus dem Nichts'),
    it('Kommt Satoshi Nakamoto wieder?')
  ];
  const down = N.causes(list, 0, 1, -1), up = N.causes(list, 0, 1, 1);
  assert.deepEqual(down.items.map(i => i.title), [list[0].title]);
  assert.ok(down.topics.includes('Geopolitik'));
  assert.deepEqual(up.items.map(i => i.title), [list[1].title]);
  assert.ok(up.topics.includes('Zölle & Handel'));
});

test('Wichtig und relevant', () => {
  assert.ok(N.important(it('Bitcoin ETFs draw $282M on Christmas Eve, reversing weekly outflows')));
  assert.ok(N.important(it('Federal Reserve issues FOMC statement')));
  assert.ok(!N.important(it('XRP-Treasury Evernorth: SBI stockt weiter auf')));
  assert.ok(!N.important(it('Would Bitcoin survive a zombie apocalypse? Big Questions')));
  assert.ok(!N.relevant(it('Gesundheit: Krankenkassen lehnen „Strafgebühren“ für Patienten ab')));
  assert.ok(!N.relevant(it('US agencies name cryptographic algorithms at risk')));
});

test('Bewegungen: 24 h und Kalendertage', () => {
  const now = new Date(2026, 11, 30, 12).getTime(), pts = [];
  const jump = new Date(2026, 11, 28, 10).getTime();
  for (let t = now - 10 * N.DAY; t <= now; t += N.HOUR) pts.push([t, t < jump ? 100 : 95]);
  assert.equal(N.change24h(pts, now).pct, 0);
  const d = N.bigDays(pts, now);
  assert.equal(d.length, 1);
  assert.equal(new Date(d[0].start).getDate(), 28);
  assert.ok(Math.abs(d[0].pct + 5) < 1e-9);
  assert.equal(N.change24h([], now), null);
});

test('RSS lesen: CDATA, Entities, fremde und unsichere Links', () => {
  const item = (title, link) => `<item><title>${title}</title><link>${link}</link><pubDate>Wed, 30 Dec 2026 10:00:00 +0000</pubDate><description><![CDATA[<img src="a.png"/><p>Teaser &amp; mehr</p>]]></description></item>`;
  const f = { src: 'X', lang: 'de', host: 'example.org' };
  const now = Date.now; Date.now = () => Date.parse('2026-12-31T00:00:00Z');
  try {
    const r = parseFeed(item('<![CDATA[Kurs &#8211; „hoch“]]>', 'https://www.example.org/a?utm_source=rss') + item('b', 'https://evil.test/') + item('c', 'javascript:alert(1)') + item('d', 'https://badexample.org/'), f);
    assert.equal(r.length, 1);
    assert.equal(r[0].title, 'Kurs – „hoch“');
    assert.equal(r[0].url, 'https://www.example.org/a');
    assert.equal(r[0].teaser, 'Teaser & mehr');
  } finally { Date.now = now; }
});
