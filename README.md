# BTC Portfolio

Persönliche Bitcoin-Portfolio-App als PWA (installierbar auf Android). Kein Server, kein Konto:
alle Daten liegen nur im Browser des Geräts. Backups als JSON-Datei (z. B. in Google Drive).

- Import: Kraken-Ledger-CSV, Bitpanda-Transaktions-CSV, BSDEX-Transaktionshistorie (Duplikate werden per Transaktions-ID erkannt)
- Schnellkauf: nur Euro-Betrag (inkl. Gebühr) und Preis pro BTC, Gebühr und BTC-Menge werden berechnet
- FIFO je Ort, Transfers behalten das Kaufdatum, Haltefrist 1 Jahr (§23 EStG), steuerfrei verkaufbare Menge
- Coinomi-Wallet wird aus Ein-/Auszahlungen berechnet, echter Stand kann zum Abgleich eingetragen werden

Kurs: CoinGecko (Fallback Coinbase, Kraken). USD→EUR für Kraken-Rewards/Tausche: EZB-Kurse via frankfurter.app.

Keine Steuerberatung. Persönliche Exporte und Backups niemals in dieses Repo committen.
