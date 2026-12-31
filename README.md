# Portfolio

Private PWA ohne Server: alle Daten bleiben im Browser des Geräts, Backups als JSON-Datei.
Persönliche Exporte und Backups niemals in dieses Repo committen.

## News

`.github/workflows/news.yml` liest halbstündlich die RSS-Feeds aus `tools/fetch-news.js` und legt sie als `news.json` auf dem Branch `news-data` ab. Die App lädt nur diese Datei. Themen, Wichtigkeit und mögliche Auslöser berechnet `news.js` auf dem Gerät. Tests: `node --test test/*.test.js`
