// Tests für die Bibliotheken in index.html (PES-Leser/-Schreiber, Digitalisierer, Formate, Optimierer, Bearbeiten)
// und die App-Dateien (Manifest, Service Worker).
// Die Skripte werden direkt aus index.html geladen – es gibt keine zweite Kopie des Codes.
// Aufruf: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const LIBS = 6; // die ersten sechs Skripte sind DOM-frei; das letzte ist die Oberfläche

function makeCtx() {
  const ctx = { atob, TextDecoder, TextEncoder, Buffer, console, Uint8Array };
  ctx.self = ctx;
  vm.createContext(ctx);
  scripts.slice(0, LIBS).forEach((s, i) => vm.runInContext(s, ctx, { filename: `index.html#script${i + 1}` }));
  return ctx;
}
const ctx = makeCtx();
const { PES, Digitizer, Formats, Optimizer, Edit } = ctx;

const exampleB64 = scripts[LIBS].match(/EXAMPLE_B64 = "([^"]+)"/)[1];
const example = () => Uint8Array.from(Buffer.from(exampleB64, "base64"));

function rng(seed) {
  return () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}
const noWarnings = (P) => assert.equal([...P.warnings].join(" | "), "", "Warnungen beim Lesen");
// Führt Code mit hartem Zeitlimit aus, damit Endlosschleifen den Test fehlschlagen lassen statt ihn aufzuhängen.
function runLimited(code, vars, ms = 3000) {
  Object.assign(ctx, vars);
  return vm.runInContext(code, ctx, { timeout: ms });
}

// ---------- Seite ----------
test("Seite: alle Skripte sind syntaktisch gültig", () => {
  assert.equal(scripts.length, LIBS + 1);
  scripts.forEach((s, i) => assert.doesNotThrow(() => new vm.Script(s, { filename: `script${i + 1}` })));
});

test("Seite: lädt keine externen Ressourcen (Datenschutz, läuft offline)", () => {
  const ext = [...html.matchAll(/(?:src|href)\s*=\s*["']?(https?:)?\/\/[^"'\s>]+/gi)].map((m) => m[0]);
  const cssUrls = [...html.matchAll(/url\(\s*["']?(https?:)?\/\//gi)].map((m) => m[0]);
  assert.deepEqual([...ext, ...cssUrls], []);
});

test("Seite: eingebundene Schriften existieren", () => {
  for (const [, path] of html.matchAll(/url\((fonts\/[^)]+)\)/g)) {
    assert.ok(readFileSync(new URL("../" + path, import.meta.url)).length > 1000, path);
  }
});

test("Seite: startet im Empty State, Beispiel nur auf Klick", () => {
  assert.match(html, /class="app empty"/);
  assert.match(html, /id="exBtn"/);
  assert.match(html, /id="exBtn2"/);
  assert.doesNotMatch(scripts[LIBS], /^\s*loadExample\(\);\s*$/m, "Beispiel wird beim Start automatisch geladen");
});

// ---------- PES-Leser ----------
test("PES: Beispieldatei wird korrekt gelesen", () => {
  const P = PES.parse(example());
  assert.equal(P.format, "PES");
  assert.equal(P.version, 6);
  noWarnings(P);
  assert.equal(P.stats.stitches, 1846);
  assert.equal(P.stats.colors, 4);
  assert.equal(P.threads.length, 4);
  assert.ok(P.bounds.w > 0 && P.bounds.h > 0);
});

test("PES: ungültige Dateien führen zu verständlichem Fehler", () => {
  assert.throws(() => PES.parse(new Uint8Array(4)), /zu klein/);
  assert.throws(() => PES.parse(new TextEncoder().encode("Hallo Welt, keine PES")), /Keine PES\/PEC-Datei/);
});

test("PES: beschädigte Dateien werfen nur Error mit Meldung und hängen nie", () => {
  const u = example(), r = rng(7);
  for (let k = 0; k < 300; k++) {
    const b = u.slice(0, Math.floor(r() * u.length));
    for (let j = 0; j < 20; j++) b[Math.floor(r() * b.length)] = (r() * 256) | 0;
    try {
      runLimited("PES.parse(buf)", { buf: b }, 2000);
    } catch (e) {
      assert.ok(e && typeof e.message === "string" && e.message.length, `Fall ${k}: ${e}`);
      assert.doesNotMatch(e.message, /timed out/, `Fall ${k} hängt`);
    }
  }
});

// ---------- PES-Schreiber ----------
test("PES: Schreiben und erneutes Lesen erhält Stiche und Farben", () => {
  const P = PES.parse(example());
  const st = [];
  for (let i = 0; i < P.cmds.length; i++) st.push([P.xs[i], P.ys[i], P.cmds[i]]);
  const n = Formats.stopsToColors(Formats.normalize({ st, threads: P.threads, meta: {} }));
  const bytes = PES.write({ stitches: n.stitches, threads: n.threads, name: "Test", author: "CI" });
  const Q = PES.parse(bytes);
  noWarnings(Q);
  assert.equal(Q.stats.stitches, P.stats.stitches);
  assert.equal(Q.stats.colors, P.stats.colors);
  assert.equal(Q.meta.name, "Test");
  assert.deepEqual([...Q.threads.map((t) => t.hex)], [...P.threads.map((t) => t.hex)]);
  assert.ok(Math.abs(Q.bounds.w - P.bounds.w) <= 1 && Math.abs(Q.bounds.h - P.bounds.h) <= 1);
});

test("PES: Umlaute und lange Namen werden sicher geschrieben", () => {
  const bytes = PES.write({ stitches: [[0, 0, 0], [10, 10, 0], [20, 0, 0]], threads: [{ r: 200, g: 10, b: 10, name: "Rot" }], name: "Größe ü".repeat(60) });
  const Q = PES.parse(bytes);
  noWarnings(Q);
  assert.equal(Q.stats.stitches, 3);
});

test("PES: PEC-Label ist immer 16 Byte ASCII (Regression: Umlaute verschoben den Maschinenblock)", () => {
  for (const name of ["Blümchen", "Größe", "Ünïcödé✿", "ab", ""]) {
    const bytes = PES.write({ stitches: [[0, 0, 0], [10, 10, 0]], threads: [{ r: 0, g: 0, b: 0 }], name });
    const pec = new DataView(bytes.buffer).getUint32(8, true);
    assert.equal(String.fromCharCode(...bytes.slice(pec, pec + 3)), "LA:");
    assert.equal(bytes[pec + 19], 13, `${name}: Label nicht 16 Byte`);
    assert.ok(bytes.slice(pec + 3, pec + 19).every((b) => b >= 0x20 && b < 0x7f), `${name}: kein ASCII`);
    noWarnings(PES.parse(bytes));
  }
  const b = PES.write({ stitches: [[0, 0, 0], [10, 10, 0]], threads: [{ r: 0, g: 0, b: 0 }], name: "Blümchen" });
  assert.equal(PES.parse(b).meta.pecLabel, "Bluemche");
});

// ---------- Weitere Formate ----------
test("Formate: EXP wird mit Farbwechsel in PES umgewandelt", () => {
  const b = [];
  for (let i = 0; i < 10; i++) b.push(20, 0);       // 10 Stiche à 2 mm nach rechts
  b.push(0x80, 0x01, 0, 0);                          // Farbwechsel
  for (let i = 0; i < 10; i++) b.push(0, 20);       // 10 Stiche nach unten (EXP: y nach oben)
  const r = Formats.toPes(new Uint8Array(b), "exp", "test");
  const Q = PES.parse(r.bytes);
  noWarnings(Q);
  assert.equal(Q.stats.stitches, 20);
  assert.equal(Q.stats.colors, 2);
  assert.equal(Q.bounds.w, 180);
  assert.equal(Q.bounds.h, 200);
});

test("Formate: unbekannte Endung wird abgelehnt", () => {
  assert.throws(() => Formats.read(new Uint8Array(10), "foo"), /nicht unterstützt/);
});

for (const ext of Formats.formats) {
  test(`Formate: .${ext} mit Zufallsdaten hängt nicht und wirft nur Error`, () => {
    const r = rng(ext.split("").reduce((a, c) => a * 31 + c.charCodeAt(0), 1) & 0xffff);
    for (let k = 0; k < 25; k++) {
      const len = [64, 600, 4000][k % 3];
      const buf = new Uint8Array(len).map(() => (r() * 256) | 0);
      try {
        runLimited("Formats.toPes(buf, ext, 'x')", { buf, ext }, 3000);
      } catch (e) {
        assert.doesNotMatch(String(e && e.message), /timed out/, `.${ext} Fall ${k} hängt`);
        assert.ok(e instanceof Error || (e && typeof e.message === "string"), `.${ext} Fall ${k}: ${e}`);
      }
    }
  });
}

// ---------- Digitalisierer ----------
test("Digitalisierer: gefülltes Quadrat ergibt gültige PES in der richtigen Größe", () => {
  const w = 100, h = 100, data = new Uint8Array(w * h).fill(1); // 100 px × 0,2 mm = 20 mm
  const objs = [{ kind: "fill", color: { r: 200, g: 30, b: 40 }, mask: { x0: 0, y0: 0, w, h, data } }];
  const r = Digitizer.generate(objs, { P: 0.2 });
  const Q = PES.parse(PES.write({ stitches: r.stitches, threads: r.threads, name: "Quadrat" }));
  noWarnings(Q);
  assert.equal(Q.stats.colors, 1);
  assert.ok(Q.stats.stitches > 300, `nur ${Q.stats.stitches} Stiche`);
  assert.ok(Math.abs(Q.bounds.w - 200) < 15 && Math.abs(Q.bounds.h - 200) < 15, `Größe ${Q.bounds.w}×${Q.bounds.h}`);
  assert.ok(Q.stats.longestStitch <= 121, "Stiche länger als 12,1 mm");
});

test("Digitalisierer: Bild-Quantisierung trennt Farben und erkennt den Hintergrund", () => {
  const w = 60, h = 60, rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4, inner = x >= 15 && x < 45 && y >= 15 && y < 45;
    rgba.set(inner ? [20, 60, 200, 255] : [255, 255, 255, 255], o);
  }
  const q = Digitizer.imageObjects(rgba, w, h, Object.assign({}, Digitizer.DEFAULTS, { colors: 2, dropBg: true, P: 0.2 }));
  assert.equal(q.objects.length, 1);
  assert.ok(q.objects[0].color.b > 150 && q.objects[0].color.r < 80);
});

test("Digitalisierer: leere Eingabe meldet einen Fehler", () => {
  assert.throws(() => Digitizer.generate([], {}), /Keine stickbaren/);
});

test("ZIP: CRC32 und Dateistruktur stimmen", () => {
  assert.equal(Digitizer.crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const data = new TextEncoder().encode("hallo");
  const z = Digitizer.zip([{ name: "a.pes", data }]);
  const dv = new DataView(z.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  assert.equal(dv.getUint32(z.length - 22, true), 0x06054b50);
  assert.equal(dv.getUint16(z.length - 22 + 10, true), 1);
  assert.equal(z.length, 30 + 5 + 5 + 46 + 5 + 22);
});

// ---------- Optimierer ----------
test("Optimierer: Analyse der Beispieldatei", () => {
  const an = Optimizer.analyze(PES.parse(example()), {});
  assert.equal(an.f.dup, 2);
  assert.equal(an.f.small, 8);
  assert.equal(an.f.tooLong, 0);
  assert.ok(an.density.max > 0);
});

test("Optimierer: Optimierte Datei ist gültig und ohne doppelte Stiche", () => {
  const P = PES.parse(example());
  const r = Optimizer.toPes(P, Object.assign({}, Optimizer.DEFAULTS, { locks: true }), { name: "opt" });
  const Q = PES.parse(r.bytes);
  noWarnings(Q);
  assert.equal(Q.stats.colors, P.stats.colors);
  assert.ok(r.log.dup >= 1);
  const an = Optimizer.analyze(Q, {});
  assert.equal(an.f.dup, 0);
  assert.equal(an.f.tooLong, 0);
});

test("Optimierer: zu lange Stiche werden geteilt", () => {
  const st = [[0, 0, 0], [0, 0, 0], [300, 0, 0], [310, 0, 0]]; // 30 mm Stich
  const P = PES.parse(PES.write({ stitches: st, threads: [{ r: 0, g: 0, b: 0, name: "Schwarz" }] }));
  // PES.write teilt selbst nicht – der lange Stich kommt als Sprung/Stich an; Optimierer muss ihn teilen
  const r = Optimizer.toPes(P, Object.assign({}, Optimizer.DEFAULTS), {});
  const Q = PES.parse(r.bytes);
  assert.ok(Q.stats.longestStitch <= 121, `längster Stich ${Q.stats.longestStitch}`);
});

// ---------- Bearbeiten ----------
// Rechteck 40 × 10 mm aus Stichen à 2 mm, rechts oben ein Markierungsstich
function rect() {
  const st = [];
  for (let x = 0; x <= 400; x += 20) st.push([x, 0, 0]);
  for (let x = 400; x >= 0; x -= 20) st.push([x, 100, 0]);
  return PES.parse(PES.write({ stitches: st, threads: [{ r: 10, g: 120, b: 60, name: "Grün" }], name: "Rechteck" }));
}
const viaPes = (P, t) => PES.parse(Edit.toPes(P, t, { name: "x" }).bytes);

test("Bearbeiten: 90° drehen tauscht Breite und Höhe, Stiche und Garn bleiben", () => {
  const P = rect(), Q = viaPes(P, Edit.op(Edit.ident(), "rotR"));
  noWarnings(Q);
  assert.equal(Q.bounds.w, P.bounds.h);
  assert.equal(Q.bounds.h, P.bounds.w);
  assert.equal(Q.stats.stitches, P.stats.stitches);
  assert.equal(Q.threads[0].hex, P.threads[0].hex);
});

test("Bearbeiten: Drehrichtung stimmt (rechts = im Uhrzeigersinn am Bildschirm)", () => {
  const P = rect(); // erster Stich liegt links oben (x klein, y klein)
  const first = (Q) => { const i = Q.cmds.findIndex((c) => c === 0); return [Q.xs[i] - (Q.bounds.minX + Q.bounds.maxX) / 2, Q.ys[i] - (Q.bounds.minY + Q.bounds.maxY) / 2]; };
  const [x0, y0] = first(P); assert.ok(x0 < 0 && y0 < 0);
  const [x1, y1] = first(viaPes(P, Edit.op(Edit.ident(), "rotR"))); assert.ok(x1 > 0 && y1 < 0, `rechts gedreht: ${x1},${y1}`); // links oben → rechts oben
  const [x2, y2] = first(viaPes(P, Edit.op(Edit.ident(), "rotL"))); assert.ok(x2 < 0 && y2 > 0, `links gedreht: ${x2},${y2}`); // links oben → links unten
  const [x3, y3] = first(viaPes(P, Edit.op(Edit.ident(), "flipH"))); assert.ok(x3 > 0 && y3 < 0);
  const [x4, y4] = first(viaPes(P, Edit.op(Edit.ident(), "flipV"))); assert.ok(x4 < 0 && y4 > 0);
});

test("Bearbeiten: viermal drehen bzw. zweimal spiegeln ergibt die Ausgangslage", () => {
  let t = Edit.ident();
  for (let i = 0; i < 4; i++) t = Edit.op(t, "rotR");
  assert.ok(Edit.isIdentity(t));
  assert.ok(Edit.isIdentity(Edit.op(Edit.op(Edit.ident(), "flipH"), "flipH")));
  assert.ok(Edit.isIdentity(Edit.op(Edit.op(Edit.ident(), "rotL"), "rotR")));
});

test("Bearbeiten: Beschreibung", () => {
  const I = Edit.ident();
  assert.equal(Edit.describe(I), "");
  assert.equal(Edit.describe(Edit.op(I, "rotR")), "90° nach rechts gedreht");
  assert.equal(Edit.describe(Edit.op(I, "rotL")), "90° nach links gedreht");
  assert.equal(Edit.describe(Edit.op(Edit.op(I, "rotR"), "rotR")), "180° gedreht");
  assert.equal(Edit.describe(Edit.withScale(Edit.op(I, "flipH"), 0.9)), "waagrecht gespiegelt, 90 %");
  assert.equal(Edit.describe(Edit.op(I, "flipV")), "senkrecht gespiegelt");
  assert.equal(Edit.describe(Edit.op(Edit.op(I, "rotR"), "flipH")), "90° nach rechts gedreht, waagrecht gespiegelt");
  assert.ok(Edit.swapsAxes(Edit.op(I, "rotR")) && !Edit.swapsAxes(Edit.op(I, "flipV")));
});

test("Bearbeiten: Skalieren ändert die Größe, zu lange Stiche werden geteilt", () => {
  const P = rect();
  const Q = viaPes(P, Edit.withScale(Edit.ident(), 1.5));
  noWarnings(Q);
  assert.ok(Math.abs(Q.bounds.w - 600) <= 1 && Math.abs(Q.bounds.h - 150) <= 1, `${Q.bounds.w}×${Q.bounds.h}`);
  // Stich von 0,0 → 0,100 (Seitenkante 10 mm) wird bei 150 % 15 mm lang und muss geteilt werden
  assert.ok(Q.stats.longestStitch <= Edit.MAXST, `längster Stich ${Q.stats.longestStitch}`);
  const S = viaPes(P, Edit.withScale(Edit.ident(), 0.5));
  assert.ok(Math.abs(S.bounds.w - 200) <= 1 && Math.abs(S.bounds.h - 50) <= 1);
});

test("Bearbeiten: Beispieldatei gedreht und gespiegelt bleibt gültig", () => {
  const P = PES.parse(example());
  const Q = viaPes(P, Edit.op(Edit.op(Edit.ident(), "rotL"), "flipV"));
  noWarnings(Q);
  assert.equal(Q.stats.stitches, P.stats.stitches);
  assert.equal(Q.stats.colors, P.stats.colors);
  // Schnitte ab dem ersten Stich zählen (ein Schnitt davor ist wirkungslos und entfällt beim Neuschreiben)
  const trims = (X) => { let n = 0, seen = false; for (const c of X.cmds) { if (c === 0) seen = true; else if (c === 2 && seen) n++; } return n; };
  assert.equal(trims(Q), trims(P));
  assert.deepEqual([...Q.threads.map((t) => t.hex)], [...P.threads.map((t) => t.hex)]);
});

test("Schablone: SVG im Maßstab 1:1 mit Rahmen, Mittelkreuz und einem Pfad je Farbe", () => {
  const P = PES.parse(example());
  const r = Edit.templateSvg(P, { hoop: { w: 100, h: 100 } });
  assert.equal(r.w, 1000 + 160); assert.equal(r.h, 1000 + 160);
  assert.match(r.svg, /^<svg [^>]*width="116mm" height="116mm"/);
  assert.equal(r.paths, P.stats.colors);
  assert.match(r.svg, /OBEN/);
  const n = Edit.templateSvg(P, {});
  assert.equal(n.w, Math.ceil(P.bounds.w + 160));
  assert.doesNotMatch(n.svg, /stroke-dasharray="24 12"/); // ohne Rahmen
});

// ---------- App-Dateien ----------
const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");

test("App: Manifest ist gültig und alle Icons existieren", () => {
  const m = JSON.parse(read("manifest.webmanifest"));
  assert.equal(m.start_url, "./");
  assert.equal(m.display, "standalone");
  for (const ic of m.icons) assert.ok(existsSync(new URL("../" + ic.src, import.meta.url)), ic.src);
  assert.ok(m.icons.some((i) => i.purpose === "maskable"));
  assert.ok(m.file_handlers[0].accept["application/x-embroidery"].includes(".pes"));
  assert.match(html, /<link rel="manifest" href="manifest.webmanifest">/);
});

test("App: Service Worker cacht nur existierende Dateien und alle, die die Seite braucht", () => {
  const sw = read("sw.js");
  assert.doesNotThrow(() => new vm.Script(sw));
  assert.match(sw, /__BUILD__/, "Platzhalter für die Version fehlt");
  const assets = JSON.parse(sw.match(/const ASSETS = (\[[\s\S]*?\]);/)[1].replace(/,\s*\]/, "]"));
  for (const a of assets) if (a !== "./") assert.ok(existsSync(new URL("../" + a, import.meta.url)), a);
  const used = [...html.matchAll(/(?:href|src)="((?:fonts|icons)\/[^"]+)"|url\(((?:fonts|icons)\/[^)]+)\)/g)].map((m) => m[1] || m[2]);
  for (const u of used) assert.ok(assets.includes(u), `${u} fehlt im Offline-Cache`);
});

test("App: CI veröffentlicht alle nötigen Dateien", () => {
  const wf = read(".github/workflows/pages.yml");
  for (const f of ["index.html", "fonts", "icons", "manifest.webmanifest", "sw.js"]) assert.match(wf, new RegExp("cp (-r )?" + f.replace(".", "\\.")), f);
  assert.match(wf, /__BUILD__/);
});
