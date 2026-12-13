// Browser-Test mit echten Maus-Ereignissen (über das Chrome DevTools Protocol, ohne Abhängigkeiten).
// element.click() würde Treffer-Prüfung und Pointer-Capture umgehen – genau dort lag schon einmal ein Fehler.
// Ohne installiertes Chrome/Chromium wird der Test übersprungen (CHROME_PATH setzt den Pfad).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const c = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  for (const p of c) if (p && existsSync(p)) return p;
  try { return execFileSync("which", ["google-chrome"], { encoding: "utf8" }).trim() || null; } catch { return null; }
}
const CHROME = findChrome();
const skip = CHROME ? false : "kein Chrome/Chromium gefunden";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml" };
let server, base, chrome, profile, downloads, ws, msgId = 0;
const pending = new Map(), events = [], exceptions = [];

function cmd(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, (d) => (d.error ? reject(new Error(method + ": " + d.error.message)) : resolve(d.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function ev(expression) {
  const r = await cmd("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function until(expression, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await ev(expression)) return true; await sleep(50); }
  return false;
}
// Echter Klick in die Mitte des Elements – geht durch Treffer-Prüfung, Pointer-Events und Capture wie bei einem Menschen
async function realClick(selector) {
  const p = await ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: "center" }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  assert.ok(p, `${selector} nicht gefunden`);
  const hit = await ev(`(() => { const e = document.elementFromPoint(${p.x}, ${p.y}), t = document.querySelector(${JSON.stringify(selector)}); return !!e && (e === t || t.contains(e)); })()`);
  assert.ok(hit, `${selector} ist verdeckt`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cmd("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
}
const isEmpty = () => ev(`document.getElementById("app").classList.contains("empty")`);
async function fresh() {
  await cmd("Page.navigate", { url: base + "index.html" });
  assert.ok(await until(`document.readyState === "complete" && !!document.getElementById("exBtn2")`), "Seite lädt nicht");
  await sleep(150);
}

before(async () => {
  if (skip) return;
  server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^([/\\])+/, "") || "index.html";
    if (path.startsWith("..")) { res.writeHead(403).end(); return; }
    try { const body = await readFile(join(ROOT, path)); res.writeHead(200, { "Content-Type": TYPES[extname(path)] || "application/octet-stream" }).end(body); }
    catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}/`;
  profile = await mkdtemp(join(tmpdir(), "pesviewer-chrome-"));
  downloads = await mkdtemp(join(tmpdir(), "pesviewer-dl-"));
  const args = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1280,900", "--no-first-run", "--no-default-browser-check", "about:blank"];
  if (process.env.CI) args.unshift("--no-sandbox");
  chrome = spawn(CHROME, args, { stdio: "ignore" });
  let port = null;
  for (let i = 0; i < 100 && !port; i++) { await sleep(100); try { port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch {} }
  assert.ok(port, "Chrome startet nicht");
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
    else if (d.method) { events.push(d); if (d.method === "Runtime.exceptionThrown") exceptions.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); }
  };
  await cmd("Page.enable"); await cmd("Runtime.enable");
  await cmd("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await cmd("Page.setInterceptFileChooserDialog", { enabled: true });
  await cmd("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads, eventsEnabled: true });
});

after(async () => {
  try { ws?.close(); } catch {}
  chrome?.kill();
  server?.close();
  await sleep(200);
  for (const d of [profile, downloads]) if (d) await rm(d, { recursive: true, force: true }).catch(() => {});
});

test("E2E: Empty State – „Beispiel ansehen“ reagiert auf echten Klick", { skip }, async () => {
  await fresh();
  assert.equal(await isEmpty(), true);
  await realClick("#exBtn2");
  assert.ok(await until(`!document.getElementById("app").classList.contains("empty")`), "Beispiel wurde nicht geladen");
  assert.match(await ev(`document.getElementById("fname").textContent`), /Beispieldatei/);
});

test("E2E: Empty State – „Datei öffnen“ öffnet den Dateidialog", { skip }, async () => {
  await fresh();
  const n = events.length;
  await realClick("#openLbl2");
  await sleep(400);
  assert.ok(events.slice(n).some((e) => e.method === "Page.fileChooserOpened"), "kein Dateidialog");
});

test("E2E: Header-Buttons funktionieren", { skip }, async () => {
  await fresh();
  let n = events.length;
  await realClick("#openLbl");
  await sleep(400);
  assert.ok(events.slice(n).some((e) => e.method === "Page.fileChooserOpened"), "kein Dateidialog über den Header");
  await realClick("#exBtn");
  assert.ok(await until(`!document.getElementById("app").classList.contains("empty")`));
});

test("E2E: Werkzeuge auf der Bühne und Bearbeiten reagieren auf echte Klicks", { skip }, async () => {
  await fresh();
  await realClick("#exBtn2");
  assert.ok(await until(`!document.getElementById("app").classList.contains("empty")`));
  const before = await ev(`document.getElementById("realBtn").getAttribute("aria-pressed")`);
  await realClick("#realBtn");
  assert.notEqual(await ev(`document.getElementById("realBtn").getAttribute("aria-pressed")`), before, "3D-Schalter reagiert nicht");
  await realClick("#realBtn");
  await realClick("#rotR");
  assert.ok(await until(`document.getElementById("fname").textContent.includes("90° nach rechts gedreht")`), "Drehen reagiert nicht");
  await realClick("#flipV");
  assert.ok(await until(`document.getElementById("fname").textContent.includes("gespiegelt")`), "Spiegeln reagiert nicht");
  await realClick("#editReset");
  assert.ok(await until(`!document.getElementById("fname").textContent.includes("gedreht")`), "Zurücksetzen reagiert nicht");
  await realClick("#playBtn");
  assert.ok(await until(`document.getElementById("playBtn").getAttribute("aria-label") === "Pause"`), "Abspielen reagiert nicht");
  await realClick("#playBtn");
});

test("E2E: „PES für die Maschine speichern“ lädt eine gültige .pes-Datei herunter", { skip }, async () => {
  await fresh();
  await realClick("#exBtn2");
  assert.ok(await until(`!document.getElementById("app").classList.contains("empty")`));
  await realClick("#sendSave");
  let files = [];
  for (let i = 0; i < 50 && !files.some((f) => f.endsWith(".pes")); i++) { await sleep(100); files = await readdir(downloads); }
  const pes = files.find((f) => f.endsWith(".pes"));
  assert.ok(pes, `keine .pes-Datei heruntergeladen (${files.join(", ")})`);
  await sleep(200);
  const head = (await readFile(join(downloads, pes))).subarray(0, 8).toString("latin1");
  assert.match(head, /^#PES00\d\d$/);
  assert.match(await ev(`document.getElementById("sendStatus").textContent`), /Gespeichert: .*\.pes/);
});

test("E2E: keine JavaScript-Fehler", { skip }, () => {
  assert.deepEqual(exceptions, []);
});
