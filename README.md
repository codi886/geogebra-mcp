# geogebra-mcp

MCP-Server, der Claude Code mit GeoGebra verbindet, plus ein Chat direkt in der GeoGebra-App.

## Ziele

- **GeoGebra-App (Standard):** Das Flatpak `org.geogebra.GeoGebra` (Classic 6) wird mit `--remote-debugging-port=9333` gestartet und über das DevTools-Protokoll gesteuert.
- **Browser:** `public/index.html` bettet GeoGebra ein und spricht über WebSocket mit dem Server (Port 8765, Variable `GEOGEBRA_MCP_PORT`).

Beide Ziele verwenden `public/bridge.js` für die eigentlichen GeoGebra-API-Aufrufe.

## Werkzeuge

`geogebra_open`, `geogebra_command`, `geogebra_cas`, `geogebra_list_objects`, `geogebra_get`, `geogebra_delete`, `geogebra_reset`, `geogebra_set_view`, `geogebra_screenshot`, `geogebra_save`, `geogebra_load`, `geogebra_get_xml`

## Installation auf einem neuen PC

Am einfachsten: den Inhalt von `prompt.txt` in Claude Code einfügen. Claude richtet dann alles selbst ein (Linux und Windows).

## Manuelle Installation

```sh
npm install
claude mcp add --scope user geogebra -- node "$PWD/server.js"
```

## Chat in der App

```sh
node chat/chat.js            # unsichtbares Eingabefeld in der Werkzeugleiste
node chat/chat.js --sichtbar # sichtbarer Chat
```

- **Unsichtbar:** Auf die leere Fläche rechts neben den Werkzeugen klicken oder Strg+Leertaste drücken. Dann tippen und mit Enter abschicken; das Ergebnis erscheint in GeoGebra.
- Jede Eingabe wird mit `claude -p` gelöst, mit nur diesem MCP-Server und einer Session pro Gespräch.

## Hinweise

- In der App nur englische Befehlsnamen verwenden (`Root`, `Circle`, …).
- Läuft die App schon ohne Debug-Port, muss sie vorher geschlossen werden.
