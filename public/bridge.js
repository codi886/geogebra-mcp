// Gemeinsame Befehle für Browser-Seite und GeoGebra-App (dort per DevTools eingespielt).
// Muss als einzelnes Skript ausführbar sein; wird bei jedem Aufruf neu geladen, damit Änderungen sofort gelten.
window.__claudeGGB = (() => {
  const api = () => window.ggbApplet;
  // GeoGebra wirft teils interne Java-Objekte: nur Text davon weitergeben
  const errText = (e) => { try { return String((e && e.message) || e).split("\n")[0].slice(0, 300); } catch { return "Unbekannter Fehler"; } };
  const handlers = {
    async eval({ commands }) {
      api().setErrorDialogsActive(false); // Fehler zurückgeben statt Dialog in GeoGebra
      const out = [];
      for (const c of commands) {
        const before = new Set(api().getAllObjectNames());
        let ok = false, err = "Befehl nicht verstanden oder ungültig";
        try { ok = api().evalCommand(c) === true; }
        catch (e) {
          err = errText(e);
          // Manche Befehlsgruppen (z.B. SetColor) lädt GeoGebra erst nach: über die async-Variante laden lassen
          if (/not loaded yet/i.test(err) && api().asyncEvalCommand) {
            try { await api().asyncEvalCommand(c); ok = true; } catch (e2) { err = errText(e2); }
          }
        }
        const created = api().getAllObjectNames().filter((n) => !before.has(n));
        // Skript-Befehle (SetColor, ShowAxes, …) liefern auch bei Erfolg false: nicht als Fehler werten
        const scripting = /^\s*(Set|Show|Hide|Zoom|Center|Delete|Rename|Fit|Start|Stop|Update|Execute|Pan|Repaint|Play|Pause|Turtle|Run|Parse|Slow|Select|Read|Copy|Lock)\w*\s*\(/i.test(c);
        if (ok) out.push({ command: c, ok, created });
        else if (scripting && err === "Befehl nicht verstanden oder ungültig")
          out.push({ command: c, ok: true, created, note: "Skript-Befehl: GeoGebra meldet keinen Erfolg zurück, Wirkung ggf. per Screenshot prüfen" });
        else out.push({ command: c, ok, error: err });
      }
      return out;
    },
    async cas({ expression }) {
      // Das CAS lädt beim ersten Aufruf nach und liefert bis dahin "?"
      for (let i = 0; i < 20; i++) {
        const r = api().evalCommandCAS(expression);
        if (r !== "?" && r !== "") return r;
        await new Promise((res) => setTimeout(res, 500));
      }
      return "?";
    },
    setLanguage({ lang }) { api().setLanguage(lang); return true; },
    list() {
      const a = api();
      return a.getAllObjectNames().map((n) => ({
        name: n, type: a.getObjectType(n), definition: a.getDefinitionString(n),
        value: a.getValueString(n), visible: a.getVisible(n),
      }));
    },
    get({ name }) {
      const a = api();
      if (!a.exists(name)) throw new Error(`Objekt "${name}" existiert nicht`);
      const type = a.getObjectType(name);
      const r = { name, type, definition: a.getDefinitionString(name),
                  value: a.getValueString(name), numeric: a.getValue(name) };
      if (/point|vector/i.test(type)) { r.x = a.getXcoord(name); r.y = a.getYcoord(name); r.z = a.getZcoord(name); }
      return r;
    },
    delete({ names }) { names.forEach((n) => api().deleteObject(n)); return true; },
    reset() { api().newConstruction(); return true; },
    png({ scale }) { return api().getPNGBase64(scale || 1, true, 72); },
    getBase64() { return new Promise((res) => api().getBase64((b) => res(b))); },
    setBase64({ data }) { api().setBase64(data); return true; },
    getXML() { return api().getXML(); },
    setView({ xmin, xmax, ymin, ymax }) { api().setCoordSystem(xmin, xmax, ymin, ymax); return true; },
    ready() { return !!(window.ggbApplet && window.ggbApplet.evalCommand); },
  };
  return {
    handlers,
    async run(method, params) {
      const h = handlers[method];
      if (!h) throw new Error("Unbekannte Methode " + method);
      if (method !== "ready" && !handlers.ready()) throw new Error("GeoGebra ist noch nicht geladen");
      try { return await h(params || {}); }
      catch (e) { throw new Error(errText(e)); }
    },
  };
})();
