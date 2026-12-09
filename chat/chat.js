#!/usr/bin/env node
// Startet die GeoGebra-App mit einem eingeblendeten Chat. Jede Eingabe wird von Claude Code
// (claude -p, mit dem GeoGebra-MCP) direkt in der App gelöst. Endet, wenn die App geschlossen wird.
import WebSocket from "ws";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launchGeoGebraApp, notify, spawnClaude } from "../platform.js";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const APP_PORT = Number(process.env.GEOGEBRA_APP_DEBUG_PORT || 9333);
const log = (...a) => console.error("[geogebra-chat]", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SYSTEM = `Du bist in einen Chat in der GeoGebra-App eingebaut. Der Nutzer tippt Mathe-Aufgaben ein, du löst sie mit den GeoGebra-Werkzeugen direkt in der offenen App.
Regeln:
- Die App ist schon offen und verbunden: geogebra_open nicht aufrufen.
- Gib die Rechnung so einfach wie möglich ein, so wie ein normaler Mensch sie in die Eingabezeile tippt (z.B. P = 10/20 + 4/20 - 2/20). Keine Visualisierung, keine Farben, keine Texte oder Raster, außer der Nutzer will es ausdrücklich.
- Eine neue, unabhängige Aufgabe: vorher geogebra_reset aufrufen. Eine Folgefrage zur selben Aufgabe: weiterrechnen ohne Reset.
- Englische Befehlsnamen verwenden.
- Antworte kurz auf Deutsch: was du eingegeben hast und das Ergebnis. Kein Markdown außer \`code\` und **fett**.`;

// ---------- nur eine Instanz ----------
const LOCK = path.join(os.tmpdir(), `geogebra-chat-${APP_PORT}.pid`);
try {
  const old = Number(fs.readFileSync(LOCK, "utf8"));
  if (old && old !== process.pid) { process.kill(old, 0); log(`läuft schon (PID ${old})`); process.exit(0); }
} catch {} // keine Datei oder Prozess existiert nicht mehr
fs.writeFileSync(LOCK, String(process.pid));

// ---------- App starten bzw. finden ----------
async function targets() {
  const r = await fetch(`http://127.0.0.1:${APP_PORT}/json`, { signal: AbortSignal.timeout(1000) });
  return (await r.json()).filter((t) => t.type === "page");
}
async function reachable() { try { return (await targets()).length > 0; } catch { return false; } }

if (!(await reachable())) {
  try { launchGeoGebraApp(APP_PORT); } catch (e) { log(e.message); notify("GeoGebra-Chat", e.message); process.exit(1); }
  const until = Date.now() + 45000;
  while (!(await reachable())) {
    if (Date.now() > until) {
      const msg = "GeoGebra-App meldet sich nicht. Läuft sie schon ohne Chat? Dann schließen und neu starten.";
      log(msg);
      notify("GeoGebra-Chat", msg);
      process.exit(1);
    }
    await sleep(500);
  }
}

// ---------- DevTools-Verbindung ----------
const target = (await targets())[0];
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
let cid = 0;
const waiting = new Map();
const cdp = (method, params = {}) => new Promise((resolve) => {
  const id = ++cid;
  waiting.set(id, resolve);
  ws.send(JSON.stringify({ id, method, params }));
});
ws.on("close", () => { log("App geschlossen – Ende"); process.exit(0); });

const VISIBLE = process.argv.includes("--sichtbar");
const PANEL = (VISIBLE ? "" : 'window.__claudeChatMode = "invisible";\n') + fs.readFileSync(path.join(HERE, "panel.js"), "utf8");
const toPanel = (fn, ...args) =>
  cdp("Runtime.evaluate", { expression: `window.__claudeChat && window.__claudeChat.${fn}(${args.map((a) => JSON.stringify(a)).join(",")})` });

ws.on("message", (raw) => {
  const m = JSON.parse(raw);
  if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); return; }
  if (m.method === "Runtime.bindingCalled" && m.params.name === "__claudeChatSend") {
    onPanel(JSON.parse(m.params.payload));
  }
  // Seite neu geladen (z.B. neue Datei): Bindung und Panel sind über addScriptToEvaluateOnNewDocument wieder da
});

await cdp("Runtime.enable");
await cdp("Page.enable");
await cdp("Runtime.addBinding", { name: "__claudeChatSend" });
await cdp("Page.addScriptToEvaluateOnNewDocument", { source: PANEL });
await cdp("Runtime.evaluate", { expression: PANEL });
log("Chat eingeblendet");

// ---------- Claude aufrufen ----------
const MCP_CFG = path.join(os.tmpdir(), `geogebra-chat-mcp-${process.pid}.json`);
fs.writeFileSync(MCP_CFG, JSON.stringify({
  mcpServers: {
    geogebra: {
      command: process.execPath,
      args: [path.join(ROOT, "server.js")],
      env: { GEOGEBRA_MCP_PORT: "8766", GEOGEBRA_APP_DEBUG_PORT: String(APP_PORT) },
    },
  },
}));
const SYS_FILE = path.join(os.tmpdir(), `geogebra-chat-system-${process.pid}.txt`);
fs.writeFileSync(SYS_FILE, SYSTEM);
process.on("exit", () => { for (const f of [MCP_CFG, SYS_FILE, LOCK]) try { fs.unlinkSync(f); } catch {} });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(0));

let sessionId = null;
let running = null;

function onPanel(msg) {
  if (msg.type === "new") {
    sessionId = null;
    if (running) running.kill();
    toPanel("busy", false);
    return;
  }
  if (msg.type === "ask") ask(VISIBLE ? msg.text : msg.text + "\n\n(Nur in GeoGebra eingeben, keine Erklärung nötig. Antworte nur mit: fertig)");
}

const STEP_NAMES = {
  geogebra_command: "gibt in GeoGebra ein", geogebra_cas: "rechnet im CAS", geogebra_reset: "leert GeoGebra",
  geogebra_get: "liest Wert", geogebra_list_objects: "liest Objekte", geogebra_screenshot: "schaut sich das Bild an",
};

function ask(text) {
  // Prompt über stdin, System-Prompt als Datei: keine Zeilenumbrüche/Sonderzeichen in der Befehlszeile (wichtig für Windows)
  const args = ["-p", "--output-format", "stream-json", "--verbose",
    "--mcp-config", MCP_CFG, "--strict-mcp-config", "--allowedTools", "mcp__geogebra",
    "--append-system-prompt-file", SYS_FILE];
  if (sessionId) args.push("--resume", sessionId);
  const p = spawnClaude(args, { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] });
  p.stdin.end(text);
  running = p;
  let buf = "", gotText = false, errText = "";
  p.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.session_id) sessionId = ev.session_id;
      if (ev.type === "assistant") {
        for (const c of ev.message?.content || []) {
          if (c.type === "tool_use" && c.name.startsWith("mcp__geogebra__")) {
            const name = c.name.replace(/^mcp__geogebra__/, "");
            const detail = name === "geogebra_command" ? ": " + (c.input.commands || []).join("  |  ")
              : name === "geogebra_cas" ? ": " + c.input.expression : "";
            toPanel("add", "step", "▸ " + (STEP_NAMES[name] || name) + detail);
          }
        }
      }
      // Nur die fertige Antwort zeigen, keine Zwischennotizen
      if (ev.type === "result") {
        gotText = true;
        if (ev.is_error) toPanel("add", "err", String(ev.result || "Fehler"));
        else if (String(ev.result || "").trim()) toPanel("add", "bot", String(ev.result).trim());
      }
    }
  });
  p.stderr.on("data", (d) => { errText += d; });
  p.on("close", (code) => {
    if (running === p) running = null;
    if (code !== 0 && code !== null && !gotText) toPanel("add", "err", "Claude ist abgebrochen: " + (errText.trim().split("\n").pop() || "Code " + code));
    toPanel("busy", false);
  });
  p.on("error", (e) => { toPanel("add", "err", "claude nicht gefunden: " + e.message); toPanel("busy", false); });
}
