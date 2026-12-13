// Tests für die Bibliotheken in index.html (PES-Leser/-Schreiber, Digitalisierer, Formate, Optimierer).
// Die Skripte werden direkt aus index.html geladen – es gibt keine zweite Kopie des Codes.
// Aufruf: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const LIBS = 5; // die ersten fünf Skripte sind DOM-frei; das letzte ist die Oberfläche

function makeCtx() {
  const ctx = { atob, TextDecoder, TextEncoder, Buffer, console, Uint8Array };
  ctx.self = ctx;
  vm.createContext(ctx);
  scripts.slice(0, LIBS).forEach((s, i) => vm.runInContext(s, ctx, { filename: `index.html#script${i + 1}` }));
  return ctx;
}
const ctx = makeCtx();
const { PES, Digitizer, Formats, Optimizer } = ctx;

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
