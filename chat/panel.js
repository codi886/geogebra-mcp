// Kompakter Chat in der GeoGebra-Werkzeugleiste (rechts neben dem letzten Werkzeug).
// Schickt Eingaben über die DevTools-Bindung window.__claudeChatSend an chat.js.
(() => {
  if (window.__claudeChat) return;
  const initInvisible = () => {
    if (document.getElementById("claude-chat")) return;
    // Unsichtbares Eingabefeld über der leeren Fläche der Werkzeugleiste: kein Text, kein Cursor, keine Antwort.
    const inp = document.createElement("input");
    inp.id = "claude-chat";
    inp.setAttribute("autocomplete", "off");
    inp.setAttribute("spellcheck", "false");
    Object.assign(inp.style, {
      position: "fixed", zIndex: 99999, border: "0", outline: "none", background: "transparent",
      color: "transparent", caretColor: "transparent", padding: "0", margin: "0", font: "14px sans-serif",
      cursor: "default", top: "0px", left: "520px", width: "400px", height: "50px",
    });
    inp.addEventListener("focus", () => { inp.style.cursor = "default"; });
    inp.addEventListener("select", () => inp.setSelectionRange(inp.value.length, inp.value.length));
    document.body.appendChild(inp);
    for (const ev of ["keydown", "keyup", "keypress", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "focusin", "click"])
      inp.addEventListener(ev, (e) => e.stopPropagation());

    const place = () => {
      const visible = (sel) => [...document.querySelectorAll(sel)].find((e) => e.getBoundingClientRect().width > 0);
      const tools = visible(".toolBPanel"), right = visible(".rightButtonPanel");
      if (!tools) return;
      const t = tools.getBoundingClientRect();
      const left = t.right + 8;
      inp.style.left = left + "px";
      inp.style.top = "0px";
      inp.style.height = (t.bottom + 5) + "px";
      inp.style.width = Math.max(100, (right ? right.getBoundingClientRect().left : window.innerWidth) - 8 - left) + "px";
    };
    place();
    window.addEventListener("resize", place);
    setInterval(place, 1000);

    let busy = false;
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { inp.value = ""; inp.blur(); }
      if (e.key === "Enter") {
        e.preventDefault();
        const t = inp.value.trim();
        inp.value = "";
        inp.blur();
        if (t && !busy) { busy = true; window.__claudeChatSend(JSON.stringify({ type: "ask", text: t })); }
      }
    });
    // Strg+Leertaste: Eingabe von überall aktivieren
    document.addEventListener("keydown", (e) => {
      if (e.ctrlKey && e.code === "Space") { e.preventDefault(); e.stopPropagation(); inp.value = ""; inp.focus(); }
    }, true);

    window.__claudeChat = {
      add: (role, text) => { if (role === "err") console.warn("[claude]", text); },
      busy: (b) => { busy = b; },
    };
  };

  const init = () => {
    if (window.__claudeChatMode === "invisible") return initInvisible();
    if (document.getElementById("claude-chat")) return;
    const css = document.createElement("style");
    css.textContent = `
      #claude-chat { position: fixed; top: 8px; left: 520px; width: 440px; z-index: 99999;
        font: 14px/1.4 system-ui, sans-serif; color: #222; }
      #claude-chat .bar { height: 36px; display: flex; align-items: center; gap: 4px; padding: 0 4px 0 10px;
        background: #fff; border: 1px solid #d5d3ea; border-radius: 18px; box-sizing: border-box; }
      #claude-chat .bar:focus-within { border-color: #6557d2; box-shadow: 0 0 0 2px rgba(101,87,210,.15); }
      #claude-chat .logo { color: #6557d2; font-weight: 700; font-size: 13px; flex: none; }
      #claude-chat input { flex: 1; min-width: 0; border: 0; outline: none; font: inherit; background: transparent; padding: 0 4px; }
      #claude-chat .bar button { flex: none; border: 0; background: transparent; color: #6557d2; cursor: pointer;
        font: inherit; font-size: 13px; height: 28px; padding: 0 8px; border-radius: 14px; }
      #claude-chat .bar button:hover { background: #efedfb; }
      #claude-chat .bar button.send { background: #6557d2; color: #fff; }
      #claude-chat .bar button:disabled, #claude-chat input:disabled { opacity: .5; cursor: default; }
      #claude-chat .log { display: none; margin-top: 6px; max-height: 55vh; overflow-y: auto; padding: 10px;
        flex-direction: column; gap: 6px; background: #fff; border: 1px solid #e3e3ee; border-radius: 12px;
        box-shadow: 0 6px 24px rgba(0,0,0,.18); }
      #claude-chat.open .log { display: flex; }
      #claude-chat .m { padding: 6px 10px; border-radius: 10px; max-width: 92%; white-space: pre-wrap; word-wrap: break-word; }
      #claude-chat .m.user { align-self: flex-end; background: #6557d2; color: #fff; }
      #claude-chat .m.bot { align-self: flex-start; background: #f5f4fc; }
      #claude-chat .m.step { align-self: flex-start; color: #888; font-size: 12px; padding: 0 4px; }
      #claude-chat .m.err { align-self: flex-start; background: #fdecec; color: #a12; }
      #claude-chat code { background: #e9e7f8; padding: 1px 4px; border-radius: 4px; font-size: 13px; }`;
    document.head.appendChild(css);

    const box = document.createElement("div");
    box.id = "claude-chat";
    box.innerHTML = `
      <div class="bar">
        <span class="logo">Claude</span>
        <input placeholder="Aufgabe eingeben …">
        <button class="send" title="Senden (Enter)">➤</button>
        <button class="tog" title="Verlauf ein-/ausblenden">▾</button>
        <button class="new" title="Neues Gespräch">Neu</button>
      </div>
      <div class="log"></div>`;
    document.body.appendChild(box);

    const log = box.querySelector(".log"), inp = box.querySelector("input"), send = box.querySelector(".send");
    const tog = box.querySelector(".tog");
    const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
    const fmt = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
    const setOpen = (o) => { box.classList.toggle("open", o && log.children.length > 0); tog.textContent = box.classList.contains("open") ? "▴" : "▾"; };

    // GeoGebra fängt Tasten, Klicks und Fokus global ab (u.a. Bildschirmtastatur): im Chat nicht weiterreichen
    for (const ev of ["keydown", "keyup", "keypress", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "focusin", "click"])
      box.addEventListener(ev, (e) => e.stopPropagation());
    // Klick daneben schließt den Verlauf
    document.addEventListener("pointerdown", () => setOpen(false), true);
    box.addEventListener("pointerdown", (e) => e.stopPropagation(), true);

    // Position: direkt rechts neben dem letzten Werkzeug, bis vor die Rückgängig-Knöpfe
    const place = () => {
      // Es gibt mehrere (versteckte) Leisten: nur die sichtbare nehmen
      const visible = (sel) => [...document.querySelectorAll(sel)].find((e) => e.getBoundingClientRect().width > 0);
      const tools = visible(".toolBPanel");
      const right = visible(".rightButtonPanel");
      if (!tools) return;
      const t = tools.getBoundingClientRect();
      const left = t.right + 16;
      const max = (right ? right.getBoundingClientRect().left : window.innerWidth) - 16 - left;
      box.style.left = left + "px";
      box.style.top = (t.top + (t.height - 36) / 2) + "px";
      box.style.width = Math.max(220, Math.min(440, max)) + "px";
    };
    place();
    window.addEventListener("resize", place);
    setInterval(place, 1000);

    const add = (role, text) => {
      const d = document.createElement("div");
      d.className = "m " + role;
      d.innerHTML = fmt(text);
      log.appendChild(d);
      setOpen(true);
      log.scrollTop = log.scrollHeight;
    };
    const busy = (b) => {
      inp.disabled = b; send.disabled = b;
      inp.placeholder = b ? "Claude rechnet …" : "Aufgabe eingeben …";
      if (!b) inp.focus();
    };
    const submit = () => {
      const t = inp.value.trim();
      if (!t || inp.disabled) return;
      add("user", t);
      inp.value = "";
      busy(true);
      window.__claudeChatSend(JSON.stringify({ type: "ask", text: t }));
    };
    send.onclick = submit;
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); submit(); }
      if (e.key === "Escape") setOpen(false);
    });
    inp.addEventListener("focus", () => setOpen(true));
    tog.onclick = () => setOpen(!box.classList.contains("open"));
    box.querySelector(".new").onclick = () => {
      log.innerHTML = "";
      setOpen(false);
      window.__claudeChatSend(JSON.stringify({ type: "new" }));
    };

    window.__claudeChat = { add, busy };
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
