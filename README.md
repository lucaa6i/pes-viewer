# PES-Viewer

Viewer und Konverter für Stickdateien, der komplett im Browser läuft – Dateien werden nirgends hochgeladen.

- öffnet Brother **PES** (Version 1–10) und **PEC**
- wandelt rund 40 weitere Stickformate (DST, EXP, JEF, VP3, HUS, XXX, PCS, SEW, SHV …) in PES um
- digitalisiert **SVG** und Bilder (PNG, JPG) automatisch
- zeigt das Muster auf Stoff, spielt den Stickablauf ab, prüft und optimiert die Datei
- speichert PES für die Übertragung an die Stickmaschine

Die ganze App ist eine einzige Datei: [`index.html`](index.html). Die Schrift (Figtree, SIL OFL 1.1) liegt in [`fonts/`](fonts) und wird selbst ausgeliefert, damit keine Anfragen an Dritte gehen.

## Entwicklung

```sh
npm test          # Node ≥ 20, keine Abhängigkeiten
```

Die Tests laden die Bibliotheken direkt aus `index.html` (PES-Leser/-Schreiber, Formate, Digitalisierer, Optimierer) und prüfen unter anderem Round-Trips, das PEC-Format und dass beschädigte Dateien keinen Hänger verursachen.

## Deployment

Jeder Push auf `main` läuft durch die Tests und wird danach per GitHub Actions auf GitHub Pages veröffentlicht (`.github/workflows/pages.yml`). Pull Requests werden nur getestet.
