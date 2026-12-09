#!/usr/bin/env node
// GeoGebra MCP: verbindet Claude (stdio-MCP) mit einer GeoGebra-Seite im Browser (WebSocket).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import WebSocket, { WebSocketServer } from "ws";
import { z } from "zod";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { launchGeoGebraApp, openUrl } from "./platform.js";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.GEOGEBRA_MCP_PORT || 8765);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const URL_BASE = `http://localhost:${PORT}/`;
const log = (...a) => console.error("[geogebra-mcp]", ...a);

// ---------- HTTP + WebSocket-Brücke ----------
const httpServer = http.createServer((req, res) => {
  if (req.url === "/" || req.url.startsWith("/?")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    fs.createReadStream(path.join(ROOT, "public/index.html")).pipe(res);
  } else if (req.url === "/bridge.js") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
    fs.createReadStream(path.join(ROOT, "public/bridge.js")).pipe(res);
  } else {
    res.writeHead(404).end();
  }
});
const wss = new WebSocketServer({ server: httpServer, path: "/ws" });

let page = null; // aktuell verbundene GeoGebra-Seite
let nextId = 1;
const pending = new Map();
const waiters = [];

wss.on("connection", (ws) => {
  if (page && page !== ws) page.close();
  page = ws;
  log("GeoGebra-Seite verbunden");
  waiters.splice(0).forEach((w) => w());
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(msg.error)) : p.resolve(msg.result);
  });
  ws.on("close", () => { if (page === ws) page = null; });
});

httpServer.on("error", (e) => {
  if (e.code === "EADDRINUSE") log(`Port ${PORT} belegt – läuft schon eine andere Instanz? (GEOGEBRA_MCP_PORT setzen)`);
  else log(e);
});
httpServer.listen(PORT, "127.0.0.1", () => log(`Seite: ${URL_BASE}`));

function waitForPage(ms = 30000) {
  if (page && page.readyState === 1) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(
      `Keine GeoGebra-Seite verbunden. Mit geogebra_open öffnen oder ${URL_BASE} im Browser aufrufen.`)), ms);
    waiters.push(() => { clearTimeout(t); resolve(); });
  });
}

async function callBrowser(method, params, timeoutMs) {
  await waitForPage(3000);
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout bei ${method}`)); }, timeoutMs);
    pending.set(id, {
      resolve: (v) => { clearTimeout(t); resolve(v); },
      reject: (e) => { clearTimeout(t); reject(e); },
    });
    page.send(JSON.stringify({ id, method, params }));
  });
}

// ---------- GeoGebra-Desktop-App (Flatpak, Electron) über DevTools-Protokoll ----------
const APP_PORT = Number(process.env.GEOGEBRA_APP_DEBUG_PORT || 9333);
const BRIDGE_SRC = () => fs.readFileSync(path.join(ROOT, "public/bridge.js"), "utf8");
let cdp = null; // { ws, id, pending }

async function appTargets() {
  const r = await fetch(`http://127.0.0.1:${APP_PORT}/json`, { signal: AbortSignal.timeout(1000) });
  return (await r.json()).filter((t) => t.type === "page");
}
async function appReachable() {
  try { return (await appTargets()).length > 0; } catch { return false; }
}

async function cdpConnect() {
  if (cdp && cdp.ws.readyState === 1) return cdp;
  const target = (await appTargets())[0];
  if (!target) throw new Error("GeoGebra-App hat kein Fenster offen");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const c = { ws, id: 0, pending: new Map() };
  await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
  ws.on("message", (raw) => {
    const m = JSON.parse(raw);
    const p = c.pending.get(m.id);
    if (p) { c.pending.delete(m.id); p(m); }
  });
  ws.on("close", () => { if (cdp === c) cdp = null; });
  cdp = c;
  return c;
}

async function callApp(method, params, timeoutMs) {
  const c = await cdpConnect();
  const id = ++c.id;
  const expression = `${BRIDGE_SRC()}\n;window.__claudeGGB.run(${JSON.stringify(method)}, ${JSON.stringify(params)})`;
  const msg = await new Promise((resolve, reject) => {
    const t = setTimeout(() => { c.pending.delete(id); reject(new Error(`Timeout bei ${method}`)); }, timeoutMs);
    c.pending.set(id, (m) => { clearTimeout(t); resolve(m); });
    c.ws.send(JSON.stringify({ id, method: "Runtime.evaluate",
      params: { expression, returnByValue: true, awaitPromise: true } }));
  });
  if (msg.error) throw new Error(msg.error.message);
  if (msg.result.exceptionDetails) {
    const ex = msg.result.exceptionDetails;
    throw new Error(ex.exception?.description?.split("\n")[0] || ex.text);
  }
  return msg.result.result.value;
}

async function openApp() {
  if (!(await appReachable())) {
    launchGeoGebraApp(APP_PORT);
    const until = Date.now() + 45000;
    while (!(await appReachable())) {
      if (Date.now() > until) throw new Error(
        "GeoGebra-App meldet sich nicht. Läuft sie schon ohne Claude? Dann schließen und nochmal geogebra_open aufrufen.");
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  const until = Date.now() + 30000;
  while (true) {
    try {
      if (await callApp("ready", {}, 2000)) {
        return;
      }
    } catch {}
    if (Date.now() > until) throw new Error("GeoGebra-App ist offen, aber die GeoGebra-API ist nicht erreichbar");
    await new Promise((r) => setTimeout(r, 500));
  }
}

// ---------- CAS-Fenster: Eingaben als echte CAS-Zeilen (nur App) ----------
// Die GeoGebra-API kann keine CAS-Zeilen anlegen. Deshalb wie ein Mensch: letzte Zeile anklicken,
// Text einfügen (GeoGebra liest eingefügten Text als normale Zeile ein) und Enter drücken.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cdpCall(method, params = {}) {
  const c = await cdpConnect();
  const id = ++c.id;
  const m = await new Promise((resolve, reject) => {
    const t = setTimeout(() => { c.pending.delete(id); reject(new Error(`Timeout bei ${method}`)); }, 10000);
    c.pending.set(id, (msg) => { clearTimeout(t); resolve(msg); });
    c.ws.send(JSON.stringify({ id, method, params }));
  });
  if (m.error) throw new Error(m.error.message);
  return m.result;
}
async function pageEval(expression) {
  const r = await cdpCall("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] || r.exceptionDetails.text);
  return r.result.value;
}
const casVisible = () => pageEval(`(() => { const v = [...document.querySelectorAll(".casView")].find((e) => e.getBoundingClientRect().width > 0); return !!v; })()`);
const casCellCount = () => pageEval(`(ggbApplet.getXML().match(/<cascell>/g) || []).length`);

// Zuweisung "a = 3+4" heißt im CAS "a := 3+4" (dort ist "=" eine Gleichung)
function toCasInput(cmd) {
  const m = cmd.match(/^\s*([A-Za-z][A-Za-z0-9_]*(?:\([a-z, ]*\))?)\s*=(?!=)\s*(.+)$/s);
  if (m && !m[2].includes("=")) return `${m[1]} := ${m[2]}`;
  return cmd;
}

async function casEnter(cmd) {
  const input = toCasInput(cmd);
  const before = await casCellCount();
  // Mitte-links der letzten (leeren) Zeile
  const pos = await pageEval(`(() => {
    const view = [...document.querySelectorAll(".casView")].find((e) => e.getBoundingClientRect().width > 0);
    const rows = [...view.querySelectorAll(".CAS-table > tbody > tr")].filter((e) => e.getBoundingClientRect().width > 0);
    const cell = rows[rows.length - 1].children[1].getBoundingClientRect();
    return { x: cell.left + 20, y: cell.top + cell.height / 2 };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"])
    await cdpCall("Input.dispatchMouseEvent", { type, x: pos.x, y: pos.y, button: "left", clickCount: 1 });
  await sleep(200);
  const pasted = await pageEval(`(() => {
    const el = document.activeElement;
    if (!el || el.tagName !== "TEXTAREA") return false;
    const dt = new DataTransfer();
    dt.setData("text/plain", ${JSON.stringify(input)});
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    return true;
  })()`);
  if (!pasted) throw new Error("CAS-Eingabezeile ließ sich nicht anklicken");
  await sleep(150);
  await cdpCall("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await cdpCall("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  // auf das Ergebnis warten (das CAS lädt beim ersten Mal nach)
  const row = before + 1;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    if ((await casCellCount()) > before) {
      const out = await pageEval(`ggbApplet.getValueString("$${row}")`);
      if (out && out !== "?") return { command: input, ok: true, cas_row: row, output: out };
    }
  }
  const out = await pageEval(`ggbApplet.getValueString("$${row}")`).catch(() => "");
  return { command: input, ok: !!out, cas_row: row, output: out || "(kein Ergebnis)" };
}

// ---------- Ziel wählen ----------
let target = null; // "app" | "browser"
async function call(method, params = {}, timeoutMs = 20000) {
  if (!target) {
    if (page && page.readyState === 1) target = "browser";
    else if (await appReachable()) target = "app";
    else throw new Error("Kein GeoGebra verbunden. Zuerst geogebra_open aufrufen.");
  }
  return target === "app" ? callApp(method, params, timeoutMs) : callBrowser(method, params, timeoutMs);
}

// ---------- MCP ----------
const server = new McpServer({ name: "geogebra", version: "0.2.0" });
const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const wrap = (fn) => async (args) => {
  try { return await fn(args); }
  catch (e) { return { ...text(`Fehler: ${e.message}`), isError: true }; }
};
const APPS = ["classic", "graphing", "geometry", "3d", "cas", "suite"];

server.registerTool("geogebra_open", {
  description: "Verbindet Claude mit GeoGebra. target 'app' (Standard) nutzt die installierte GeoGebra-Desktop-App (Classic 6), 'browser' öffnet eine GeoGebra-Seite im Browser; dort wählt app die GeoGebra-App.",
  inputSchema: {
    target: z.enum(["app", "browser"]).optional().describe("Standard: app"),
    app: z.enum(APPS).optional().describe("Nur für target=browser. Standard: classic"),
  },
}, wrap(async ({ target: want = "app", app }) => {
  if (want === "app") {
    await openApp();
    target = "app";
    return text("Mit der GeoGebra-App verbunden.");
  }
  target = "browser";
  if (page && page.readyState === 1) {
    if (app && app !== (await callBrowser("app", {}, 5000))) {
      await callBrowser("reload", { app }, 5000);
      page = null;
      await waitForPage(30000);
    }
    return text(`GeoGebra im Browser ist verbunden (${URL_BASE}).`);
  }
  const url = URL_BASE + (app ? `?app=${app}` : "");
  openUrl(url);
  await waitForPage(45000);
  return text(`GeoGebra im Browser geöffnet und verbunden: ${url}`);
}));

server.registerTool("geogebra_command", {
  description: "Führt GeoGebra-Befehle aus wie in der Eingabezeile. Immer ENGLISCHE Befehlsnamen verwenden (funktionieren in jeder Sprache), z.B. 'f(x)=x^2-2', 'A=(1,2)', 'c=Circle(A,3)', 'Root(f)', 'Tangent(A,f)', 'SetColor(f,\"red\")', 'SetCaption(A,\"Text\")'. Gibt pro Befehl Erfolg und neu erzeugte Objekte zurück. Ist in der App das CAS-Fenster offen, landen die Befehle automatisch als CAS-Zeilen dort (Zuweisungen 'a = …' werden zu 'a := …'), und das Ergebnis jeder Zeile wird zurückgegeben.",
  inputSchema: { commands: z.array(z.string()).min(1).describe("Ein Befehl pro Eintrag, in Reihenfolge") },
}, wrap(async ({ commands }) => {
  await call("ready"); // legt das Ziel fest
  if (target === "app" && (await casVisible())) {
    const out = [];
    for (const c of commands) out.push(await casEnter(c));
    return text({ view: "CAS", results: out });
  }
  return text(await call("eval", { commands }));
}));

server.registerTool("geogebra_cas", {
  description: "Wertet einen Ausdruck mit dem GeoGebra-CAS aus (symbolisch), z.B. 'Solve(x^2-4=0)', 'Derivative(sin(x)*x)', 'Integral(x^2,0,1)'.",
  inputSchema: { expression: z.string() },
}, wrap(async ({ expression }) => text(await call("cas", { expression }, 30000))));

server.registerTool("geogebra_list_objects", {
  description: "Listet alle Objekte der aktuellen Konstruktion mit Typ, Definition und Wert.",
  inputSchema: {},
}, wrap(async () => text(await call("list"))));

server.registerTool("geogebra_get", {
  description: "Liest ein einzelnes Objekt aus (Typ, Definition, Wert, numerischer Wert, Koordinaten).",
  inputSchema: { name: z.string() },
}, wrap(async ({ name }) => text(await call("get", { name }))));

server.registerTool("geogebra_delete", {
  description: "Löscht Objekte (abhängige Objekte werden mitgelöscht).",
  inputSchema: { names: z.array(z.string()).min(1) },
}, wrap(async ({ names }) => { await call("delete", { names }); return text("Gelöscht: " + names.join(", ")); }));

server.registerTool("geogebra_reset", {
  description: "Leert die Konstruktion (neue, leere Datei).",
  inputSchema: {},
}, wrap(async () => { await call("reset"); return text("Konstruktion geleert."); }));

server.registerTool("geogebra_set_view", {
  description: "Setzt den sichtbaren Bereich des Grafikfensters.",
  inputSchema: { xmin: z.number(), xmax: z.number(), ymin: z.number(), ymax: z.number() },
}, wrap(async (a) => { await call("setView", a); return text("Ansicht gesetzt."); }));

server.registerTool("geogebra_screenshot", {
  description: "Gibt ein PNG-Bild des Grafikfensters zurück, um das Ergebnis zu prüfen. Optional als Datei speichern.",
  inputSchema: {
    scale: z.number().positive().max(4).optional().describe("Skalierung, Standard 1"),
    save_to: z.string().optional().describe("Absoluter Pfad für eine .png-Datei"),
  },
}, wrap(async ({ scale, save_to }) => {
  const b64 = await call("png", { scale });
  if (!b64) throw new Error("Kein Bild erhalten (Grafikfenster leer oder ausgeblendet?)");
  const content = [{ type: "image", data: b64, mimeType: "image/png" }];
  if (save_to) {
    fs.writeFileSync(save_to, Buffer.from(b64, "base64"));
    content.push({ type: "text", text: `Gespeichert: ${save_to}` });
  }
  return { content };
}));

server.registerTool("geogebra_save", {
  description: "Speichert die Konstruktion als .ggb-Datei (in GeoGebra wieder öffenbar).",
  inputSchema: { path: z.string().describe("Absoluter Pfad, endet auf .ggb") },
}, wrap(async ({ path: p }) => {
  const b64 = await call("getBase64", {}, 30000);
  fs.writeFileSync(p, Buffer.from(b64, "base64"));
  return text(`Gespeichert: ${p}`);
}));

server.registerTool("geogebra_load", {
  description: "Lädt eine .ggb-Datei in die GeoGebra-Seite.",
  inputSchema: { path: z.string() },
}, wrap(async ({ path: p }) => {
  await call("setBase64", { data: fs.readFileSync(p).toString("base64") }, 30000);
  return text(`Geladen: ${p}`);
}));

server.registerTool("geogebra_get_xml", {
  description: "Gibt das komplette GeoGebra-XML der Konstruktion zurück (für Details wie Farben, Stile, Ansichten).",
  inputSchema: {},
}, wrap(async () => text(await call("getXML"))));

await server.connect(new StdioServerTransport());
log("MCP bereit");
