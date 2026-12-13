# PES-Viewer

Viewer und Konverter für Stickdateien, der komplett im Browser läuft – Dateien werden nirgends hochgeladen.

- öffnet Brother **PES** (Version 1–10) und **PEC**
- wandelt rund 40 weitere Stickformate (DST, EXP, JEF, VP3, HUS, XXX, PCS, SEW, SHV …) in PES um
- digitalisiert **SVG** und Bilder (PNG, JPG) automatisch
- zeigt das Muster auf Stoff, spielt den Stickablauf ab, prüft und optimiert die Datei
- dreht, spiegelt und skaliert Motive (mit Warnung, wenn die Stichdichte nicht mehr passt)
- druckt eine Positionierschablone im Maßstab 1:1 und ein Arbeitsblatt mit Garnfolge
- speichert PES direkt für die Übertragung an die Stickmaschine
- lässt sich als App installieren, läuft offline und öffnet Stickdateien über „Öffnen mit …“ bzw. „Teilen an …“ (Android)

Die ganze App steckt in einer Datei: [`index.html`](index.html). Dazu kommen:

- [`fonts/`](fonts) – die Schrift Figtree (SIL OFL 1.1), selbst ausgeliefert, damit keine Anfragen an Dritte gehen
- [`manifest.webmanifest`](manifest.webmanifest), [`sw.js`](sw.js), [`icons/`](icons) – Installation als App, Offline-Cache, Öffnen/Teilen von Dateien

## Entwicklung

```sh
npm test          # Node ≥ 20, keine Abhängigkeiten
```

Die Tests laden die Bibliotheken direkt aus `index.html` (PES-Leser/-Schreiber, Formate, Digitalisierer, Optimierer) und prüfen unter anderem Round-Trips, das PEC-Format und dass beschädigte Dateien keinen Hänger verursachen.

## Deployment

Jeder Push auf `main` läuft durch die Tests und wird danach per GitHub Actions auf GitHub Pages veröffentlicht (`.github/workflows/pages.yml`). Dabei ersetzt die CI `__BUILD__` in `sw.js` durch den Commit, sodass jede Version einen eigenen Offline-Cache bekommt. Pull Requests werden nur getestet.
