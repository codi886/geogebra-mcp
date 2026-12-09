// Plattform-Unterschiede (Linux / Windows / macOS) an einer Stelle.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const isWin = process.platform === "win32";
const isMac = process.platform === "darwin";

// Ausführbare Datei der GeoGebra-Classic-6-App finden.
// Überschreibbar mit GEOGEBRA_APP_CMD (voller Pfad zur GeoGebra.exe bzw. zum Programm).
export function findGeoGebraApp() {
  if (process.env.GEOGEBRA_APP_CMD) return { cmd: process.env.GEOGEBRA_APP_CMD, args: [] };
  if (isWin) {
    const roots = [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean);
    for (const root of roots) {
      for (const dir of ["GeoGebra_6", "GeoGebra Classic", "GeoGebra 6", "GeoGebra"]) {
        const base = path.join(root, dir);
        if (!fs.existsSync(base)) continue;
        // Squirrel-Installation: echte exe liegt in app-<version>\GeoGebra.exe (neueste nehmen)
        const appDirs = fs.readdirSync(base).filter((d) => /^app-/.test(d)).sort().reverse();
        for (const d of appDirs) {
          const exe = path.join(base, d, "GeoGebra.exe");
          if (fs.existsSync(exe)) return { cmd: exe, args: [] };
        }
        const exe = path.join(base, "GeoGebra.exe");
        if (fs.existsSync(exe)) return { cmd: exe, args: [] };
      }
    }
    return null;
  }
  if (isMac) {
    const app = "/Applications/GeoGebra Classic 6.app/Contents/MacOS/GeoGebra Classic 6";
    return fs.existsSync(app) ? { cmd: app, args: [] } : null;
  }
  // Linux: Flatpak
  return { cmd: "flatpak", args: ["run", "org.geogebra.GeoGebra"] };
}

export function launchGeoGebraApp(debugPort) {
  const app = findGeoGebraApp();
  if (!app) throw new Error("GeoGebra Classic 6 nicht gefunden. Pfad zur GeoGebra.exe in der Umgebungsvariable GEOGEBRA_APP_CMD angeben.");
  spawn(app.cmd, [...app.args, `--remote-debugging-port=${debugPort}`], { detached: true, stdio: "ignore" }).unref();
}

export function openUrl(url) {
  const [cmd, args] = isWin ? ["cmd", ["/c", "start", "", url]] : isMac ? ["open", [url]] : ["xdg-open", [url]];
  spawn(cmd, args, { detached: true, stdio: "ignore" }).unref();
}

export function notify(title, msg) {
  if (isWin || isMac) return; // Meldung steht ohnehin auf der Konsole
  spawn("notify-send", [title, msg], { stdio: "ignore" }).on("error", () => {});
}

// claude starten; unter Windows ist es oft claude.cmd, das braucht eine Shell
export function spawnClaude(args, opts) {
  if (!isWin) return spawn("claude", args, opts);
  const quote = (a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
  return spawn(["claude", ...args.map(quote)].join(" "), { ...opts, shell: true });
}
