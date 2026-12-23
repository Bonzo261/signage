/*
 * Editor voor de dia "Vrij indelen". Draait in de browser, zonder bouwstap.
 *
 * Terwijl je sleept of typt, tekent de editor de onderdelen zelf (met dezelfde lettertypen en
 * kleuren) op de lege dia van de server. Even later komt het echte beeld van de server eroverheen,
 * dus als je stopt zie je precies wat er op de tv komt. De regels voor maten en automatische
 * kleuren zijn dezelfde als in free.ts en freeElement in templates.ts.
 */
(() => {
  const cfg = JSON.parse(document.getElementById("fe-data").textContent);
  const root = document.getElementById("fe");
  const form = root.closest("form");
  const stage = document.getElementById("fe-stage");
  const panel = document.getElementById("fe-panel");
  const note = document.getElementById("fe-note");
  const undoBtn = document.getElementById("fe-undo");
  const redoBtn = document.getElementById("fe-redo");
  const phone = matchMedia("(max-width:700px)");
  const { w: W, h: H } = cfg;
  const MIN = 20;
  const NAMES = { title: "Titel", text: "Tekst", list: "Lijst", image: "Afbeelding", video: "Video", logo: "Logo", shape: "Vlak" };

  let items = cfg.items;
  let selected = -1;
  let theme = { ink: "#1b2430", heading: "#1b2430", line: "#dde3ea", frame: { radius: 0, border: 0, borderColor: "#fff", shadow: false }, footerTop: null, primary: "#1b2430", accent: "#96d6f2", orgName: "" };

  const el = (tag, props = {}, ...children) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "style") Object.assign(e.style, v);
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (k in e && k !== "list") e[k] = v;
      else e.setAttribute(k, v);
    }
    e.append(...children.filter((c) => c !== null && c !== undefined));
    return e;
  };

  const bg = el("img", { className: "fe-bg", alt: "" });
  const canvas = el("div", { className: "fe-canvas", style: { width: `${W}px`, height: `${H}px` } });
  const real = el("img", { className: "fe-real", alt: "" });
  const over = el("div", { className: "fe-over" });
  // Het echte beeld ligt onder de (dan onzichtbare) onderdelen, zodat die aanklikbaar blijven.
  stage.append(bg, real, canvas, over);
  const scale = () => stage.clientWidth / W || 1;

  // ---------- Tekenen ----------

  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const fixed = (c, auto) => ({ auto, hoofdkleur: theme.primary, accent: theme.accent, wit: "#ffffff", donker: "#1b2430" })[c] ?? c;
  function colors(i) {
    const it = items[i];
    const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
    let light = theme.ink === "#ffffff";
    for (let j = i - 1; j >= 0; j--) {
      const s = items[j];
      if (s.type === "shape" && s.opacity >= 50 && cx >= s.x && cx <= s.x + s.w && cy >= s.y && cy <= s.y + s.h) {
        light = luminance(fixed(s.color, theme.accent)) < 0.3;
        break;
      }
    }
    const ink = fixed(it.color, light ? "#ffffff" : "#1b2430");
    return { ink, heading: it.color === "auto" ? (light ? "#ffffff" : theme.primary) : ink, line: light ? "rgba(255,255,255,.35)" : "#dde3ea", fill: fixed(it.color, theme.accent) };
  }
  const FLEX = { links: "left", midden: "center", rechts: "right", boven: "flex-start", onder: "flex-end" };
  const px = (n) => `${n}px`;

  function textLines(it, c) {
    const head = it.type === "title";
    const box = el("div", { className: "in", style: {
      display: "flex", flexDirection: "column", justifyContent: it.valign === "midden" ? "center" : FLEX[it.valign], textAlign: FLEX[it.align],
      fontFamily: head ? "dia-kop" : "dia-tekst", fontWeight: head || it.bold ? 700 : 400, fontSize: px(it.size), lineHeight: head ? 1.1 : 1.35, color: head ? c.heading : c.ink,
    } });
    for (const l of it.text.split("\n"))
      box.append(l.trim() ? el("div", { textContent: l.trim(), style: { flexShrink: 0, overflowWrap: "anywhere" } }) : el("div", { style: { flexShrink: 0, height: px(Math.round(it.size * 0.5)) } }));
    return box;
  }

  function listRows(it, c) {
    const rows = it.text.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
      const i = l.indexOf("|");
      return i === -1 ? [l, null] : [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    });
    const two = rows.some((r) => r[1] !== null), stack = two && it.w < 1000;
    const box = el("div", { className: "in", style: { display: "flex", flexDirection: "column", justifyContent: it.valign === "midden" ? "center" : FLEX[it.valign], fontFamily: "dia-tekst", fontSize: px(it.size), lineHeight: 1.2, color: c.ink } });
    for (const [left, right] of rows)
      box.append(el("div", { style: { display: "flex", flexShrink: 0, flexDirection: stack ? "column" : "row", alignItems: stack ? "stretch" : "center", padding: `${Math.round(it.size * 0.32)}px 0`, borderBottom: `2px solid ${c.line}` } },
        two
          ? el("div", { textContent: left, style: { fontWeight: 700, color: c.heading, flexShrink: 0, width: stack ? "auto" : px(Math.round(it.w * 0.307)) } })
          : el("div", { style: { width: "28px", height: "28px", borderRadius: "14px", background: theme.accent, marginRight: "36px", flexShrink: 0 } }),
        el("div", { textContent: two ? (right ?? "") : left, style: { flex: 1 } })));
    return box;
  }

  function content(i) {
    const it = items[i], c = colors(i), f = theme.frame, small = Math.floor(Math.min(it.w, it.h) / 2);
    if (it.type === "title" || it.type === "text") return textLines(it, c);
    if (it.type === "list") return listRows(it, c);
    if (it.type === "shape") return el("div", { className: "in", style: { background: c.fill, opacity: it.opacity / 100, borderRadius: px(Math.min({ huisstijl: f.radius, recht: 0, rond: 9999 }[it.corners], small)) } });
    if (it.type === "logo") {
      if (!cfg.logo) return el("div", { className: "in", textContent: theme.orgName, style: { display: "flex", alignItems: "center", fontFamily: "dia-kop", fontWeight: 700, fontSize: px(Math.round(it.h * 0.5)), color: c.heading } });
      const pad = it.badge ? Math.round(it.h * 0.1) : 0;
      return el("div", { className: "in", style: it.badge ? { background: "#fff", borderRadius: px(Math.round(it.h / 5)) } : {} },
        el("img", { src: `/media/${cfg.logo}`, alt: "", draggable: false, style: { position: "absolute", left: px(pad * 2), top: px(pad), width: px(it.w - pad * 4), height: px(it.h - pad * 2), objectFit: "contain" } }));
    }
    if (!it.media) return el("div", { className: "in empty", textContent: it.type === "video" ? "Kies een video" : "Kies een afbeelding" });
    const border = it.frame ? Math.min(f.border, 2 * Math.round(Math.min(it.w, it.h) / 16)) : 0;
    const radius = it.frame ? Math.min(f.radius, small) : 0;
    const contain = it.fit === "passend";
    const src = { src: `/media/${it.media}`, style: { position: "absolute", left: px(border), top: px(border), width: px(it.w - 2 * border), height: px(it.h - 2 * border), objectFit: contain ? "contain" : "cover", borderRadius: px(Math.max(0, radius - border)), background: contain && (border || it.type === "video") ? theme.primary : "none" } };
    return el("div", { className: "in", style: { borderRadius: px(radius), background: border ? f.borderColor : "none", boxShadow: it.frame && f.shadow && (!contain || border || it.type === "video") ? "0 18px 50px rgba(0,0,0,.35)" : "none" } },
      it.type === "video" ? el("video", { ...src, src: `${src.src}#t=1`, muted: true, preload: "metadata" }) : el("img", { ...src, alt: "", draggable: false }));
  }

  const describe = (it) => {
    const m = it.media && [...cfg.images, ...cfg.videos].find((x) => x.id === it.media);
    const extra = it.text ? it.text.replace(/\s+/g, " ").trim().slice(0, 40) : m ? m.name : "";
    return NAMES[it.type] + (extra ? `: ${extra}` : "");
  };

  function place(node, it) {
    Object.assign(node.style, { left: px(it.x), top: px(it.y), width: px(it.w), height: px(it.h) });
  }

  function draw() {
    canvas.replaceChildren(...items.map((it, i) => {
      const node = el("div", { className: "fe-item", tabIndex: 0, role: "button", "aria-label": describe(it) }, content(i));
      node.dataset.i = i;
      place(node, it);
      return node;
    }));
    drawOver();
  }

  function drawOver(guides = []) {
    const s = scale();
    canvas.style.transform = `scale(${s})`;
    over.replaceChildren();
    const it = items[selected];
    if (it) {
      const sel = el("div", { className: "fe-sel", style: { left: px(it.x * s), top: px(it.y * s), width: px(it.w * s), height: px(it.h * s) } });
      for (const [dir, x, y] of [["nw", 0, 0], ["n", 50, 0], ["ne", 100, 0], ["e", 100, 50], ["se", 100, 100], ["s", 50, 100], ["sw", 0, 100], ["w", 0, 50]]) {
        const h = el("i", { style: { left: `${x}%`, top: `${y}%`, cursor: `${dir}-resize` } });
        h.dataset.dir = dir;
        sel.append(h);
      }
      over.append(sel);
    }
    for (const g of guides) over.append(el("div", { className: `fe-guide ${g.v ? "v" : "h"}`, style: g.v ? { left: px(g.at * s) } : { top: px(g.at * s) } }));
  }

  // ---------- Opslaan in het formulier, voorbeeld van de server ----------

  function sync() {
    const media = [...new Set(items.filter((i) => i.type === "image" && i.media).map((i) => i.media))].slice(0, cfg.slots.length);
    cfg.slots.forEach((slot, n) => (form.elements[`f_${slot}`].value = media[n] ?? ""));
    form.elements.f_video.value = items.find((i) => i.type === "video")?.media ?? "";
    form.elements.f_layout.value = JSON.stringify({
      portrait: cfg.portrait,
      items: items.map(({ media: m, ...i }) => ({ ...i, src: i.type === "image" && media.includes(m) ? cfg.slots[media.indexOf(m)] : null })),
    });
  }

  let timer, seq = 0, realUrl;
  /** Vanaf nu tekent de editor zelf, tot er een nieuw beeld van de server is. */
  function draft() {
    seq++;
    stage.classList.remove("real");
    clearTimeout(timer);
  }
  async function render() {
    const n = ++seq;
    sync();
    note.textContent = "Voorbeeld bijwerken…";
    try {
      const res = await fetch(`/slides/${cfg.slideId}/live-preview.png`, { method: "POST", body: new URLSearchParams(new FormData(form)) });
      if (n !== seq) return;
      if (!res.ok) { note.textContent = "Voorbeeld kon niet worden gemaakt."; return; }
      const url = URL.createObjectURL(await res.blob());
      real.src = url;
      await real.decode();
      if (realUrl) URL.revokeObjectURL(realUrl);
      realUrl = url;
      if (n !== seq) return;
      stage.classList.add("real");
      note.textContent = dirty ? "Zo komt de dia op de tv zodra je op Opslaan klikt." : "Zo is de dia opgeslagen.";
    } catch { if (n === seq) note.textContent = "Geen verbinding met de server. Je kunt wel verder werken."; }
  }
  function renderLater() {
    draft();
    timer = setTimeout(render, 400);
  }
  let stageSeq = 0;
  async function loadStage() {
    const n = ++stageSeq;
    sync();
    try {
      const res = await fetch(`/slides/${cfg.slideId}/stage.json`, { method: "POST", body: new URLSearchParams(new FormData(form)) });
      if (!res.ok || n !== stageSeq) return;
      const { background, ...t } = await res.json();
      theme = t;
      bg.src = background;
      draw();
    } catch { /* het echte beeld meldt al dat er geen verbinding is */ }
  }

  // ---------- Ongedaan maken ----------

  let dirty = false, past = [], future = [], saved = JSON.stringify(items), lastKey = null, lastAt = 0;
  /** Legt een wijziging vast. Snel achter elkaar hetzelfde veld wijzigen (typen) telt als één stap. */
  function commit(key = null) {
    const now = JSON.stringify(items);
    if (now !== saved) {
      if (!(key && key === lastKey && Date.now() - lastAt < 1000)) past.push(saved);
      if (past.length > 100) past.shift();
      future = [];
      saved = now;
      dirty = true;
      renderLater();
    } else if (!stage.classList.contains("real")) renderLater();
    lastKey = key;
    lastAt = Date.now();
    history();
  }
  function history() {
    undoBtn.disabled = !past.length;
    redoBtn.disabled = !future.length;
  }
  function step(from, to) {
    if (!from.length) return;
    to.push(saved);
    saved = from.pop();
    items = JSON.parse(saved);
    if (selected >= items.length) selected = -1;
    lastKey = null;
    dirty = true;
    renderLater();
    draw();
    drawPanel();
    history();
  }
  undoBtn.onclick = () => step(past, future);
  redoBtn.onclick = () => step(future, past);

  // ---------- Slepen en vergroten ----------

  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
  const minSize = (it) => (it.type === "shape" ? 2 : MIN);

  /** Lijnen waar een onderdeel op vastklikt: randen, midden en marges van de dia, en de andere onderdelen. */
  function snapLines(skip) {
    const pad = cfg.portrait ? 64 : 100;
    const v = [0, pad, W / 2, W - pad, W], h = [0, 90, H / 2, H - 90, H];
    if (theme.footerTop) h.push(theme.footerTop);
    items.forEach((o, i) => {
      if (i === skip) return;
      v.push(o.x, o.x + o.w / 2, o.x + o.w);
      h.push(o.y, o.y + o.h / 2, o.y + o.h);
    });
    return { v, h };
  }
  /** Kleinste verschuiving waarmee een van de punten op een lijn komt, of null als er niets dichtbij is. */
  function nearest(points, lines, reach) {
    let best = null;
    for (const p of points) for (const l of lines) if (Math.abs(l - p) <= reach && (!best || Math.abs(l - p) < Math.abs(best.d))) best = { d: l - p, at: l };
    return best;
  }

  let drag = null;
  stage.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    const dir = e.target.dataset?.dir;
    const node = e.target.closest?.(".fe-item");
    if (!dir && !node) return select(-1);
    if (!dir) select(Number(node.dataset.i));
    if (phone.matches) return;
    e.preventDefault();
    canvas.children[selected]?.focus({ preventScroll: true });
    drag = { id: e.pointerId, dir, x: e.clientX, y: e.clientY, from: { ...items[selected] }, lines: snapLines(selected), moved: false };
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const s = scale();
    let dx = (e.clientX - drag.x) / s, dy = (e.clientY - drag.y) / s;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) * s < 4) return;
      drag.moved = true;
      draft();
    }
    const it = items[selected], a = drag.from, guides = [];
    const reach = e.altKey ? -1 : 8 / s;
    if (!drag.dir) {
      // Met Shift alleen recht opzij of recht omhoog.
      if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
      let x = clamp(a.x + dx, 0, W - a.w), y = clamp(a.y + dy, 0, H - a.h);
      const v = nearest([x, x + a.w / 2, x + a.w], drag.lines.v, reach), h = nearest([y, y + a.h / 2, y + a.h], drag.lines.h, reach);
      if (v && x + v.d >= 0 && x + v.d + a.w <= W) { x += v.d; guides.push({ v: true, at: v.at }); }
      if (h && y + h.d >= 0 && y + h.d + a.h <= H) { y += h.d; guides.push({ v: false, at: h.at }); }
      it.x = Math.round(x);
      it.y = Math.round(y);
      place(canvas.children[selected], it);
    } else {
      let l = a.x, t = a.y, r = a.x + a.w, b = a.y + a.h;
      const edge = (p, lines, isV) => {
        const n = nearest([p], lines, reach);
        if (n) guides.push({ v: isV, at: n.at });
        return n ? n.at : p;
      };
      if (drag.dir.includes("w")) l = clamp(edge(l + dx, drag.lines.v, true), 0, r - minSize(it));
      if (drag.dir.includes("e")) r = clamp(edge(r + dx, drag.lines.v, true), l + minSize(it), W);
      if (drag.dir.includes("n")) t = clamp(edge(t + dy, drag.lines.h, false), 0, b - minSize(it));
      if (drag.dir.includes("s")) b = clamp(edge(b + dy, drag.lines.h, false), t + minSize(it), H);
      Object.assign(it, { x: Math.round(l), y: Math.round(t), w: Math.round(r - l), h: Math.round(b - t) });
      draw();
    }
    drawOver(guides);
  });
  const drop = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { moved } = drag;
    drag = null;
    if (!moved) return;
    draw();
    canvas.children[selected]?.focus({ preventScroll: true });
    drawPanel();
    commit();
  };
  stage.addEventListener("pointerup", drop);
  stage.addEventListener("pointercancel", drop);
  stage.addEventListener("dblclick", () => panel.querySelector("textarea")?.focus());
  // Met Tab langs de onderdelen lopen selecteert ze ook.
  canvas.addEventListener("focusin", (e) => { const i = Number(e.target.dataset.i); if (!drag && i !== selected) select(i); });

  stage.addEventListener("keydown", (e) => {
    const it = items[selected];
    if (!it) return;
    const d = e.shiftKey ? 1 : 10;
    const move = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
    if (move && !phone.matches) {
      it.x = clamp(it.x + move[0], 0, W - it.w);
      it.y = clamp(it.y + move[1], 0, H - it.h);
      place(canvas.children[selected], it);
      drawOver();
      drawPanel();
      commit(`move${selected}`);
    } else if (e.key === "Delete" || e.key === "Backspace") remove();
    else if (e.key === "Escape") select(-1);
    else return;
    e.preventDefault();
  });
  document.addEventListener("keydown", (e) => {
    // In een tekstvak werkt Ctrl+Z zoals altijd: op de tekst zelf.
    if (!(e.ctrlKey || e.metaKey) || e.target.closest?.("input,textarea,select")) return;
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) step(past, future);
    else if (k === "y" || (k === "z" && e.shiftKey)) step(future, past);
    else if (k === "d" && items[selected]) copy();
    else return;
    e.preventDefault();
  });

  // ---------- Onderdelen toevoegen en wijzigen ----------

  function select(i) {
    if (i === selected) return;
    selected = i;
    drawOver();
    drawPanel();
  }
  /** Zet een onderdeel erbij; een video blijft altijd bovenop. */
  function insert(it) {
    if (items.length >= cfg.maxItems) return void (note.textContent = `Er passen hooguit ${cfg.maxItems} onderdelen op een dia.`);
    const at = it.type !== "video" && items.at(-1)?.type === "video" ? items.length - 1 : items.length;
    items.splice(at, 0, it);
    selected = at;
    draw();
    drawPanel();
    commit();
  }
  const base = { text: "", size: 48, align: "links", valign: "boven", bold: false, color: "auto", opacity: 100, corners: "huisstijl", fit: "vullen", frame: true, badge: true, media: null };
  const fresh = {
    title: { w: 1000, h: 110, text: "Nieuwe titel", size: 88 },
    text: { w: 800, h: 220, text: "Nieuwe tekst", size: 48 },
    list: { w: 900, h: 330, text: "Eerste regel\nTweede regel\nDerde regel", size: 48 },
    image: { w: 720, h: 480 },
    video: { w: 960, h: 540 },
    logo: { w: 360, h: 130 },
    shape: { w: 600, h: 300 },
  };
  root.querySelector(".fe-bar").addEventListener("click", (e) => {
    const type = e.target.dataset?.add;
    if (!type) return;
    if (type === "video") {
      const i = items.findIndex((x) => x.type === "video");
      if (i >= 0) { select(i); note.textContent = "Er past één video op een dia. Kies rechts een andere video."; return; }
    }
    const it = { ...base, type, ...fresh[type] };
    it.w = Math.min(it.w, W - 128);
    // Iets verspringen, zodat nieuwe onderdelen niet precies op elkaar liggen.
    it.x = Math.round((W - it.w) / 2);
    it.y = Math.round((H - it.h) / 2);
    while (items.some((o) => o.x === it.x && o.y === it.y) && it.y + it.h + 40 < H && it.x + it.w + 40 < W) { it.x += 40; it.y += 40; }
    insert(it);
  });
  function remove() {
    items.splice(selected, 1);
    selected = -1;
    draw();
    drawPanel();
    commit();
  }
  function copy() {
    const it = items[selected];
    if (it.type === "video") return;
    insert({ ...it, x: clamp(it.x + 40, 0, W - it.w), y: clamp(it.y + 40, 0, H - it.h) });
  }
  function reorder(d) {
    const to = selected + d;
    if (!items[to] || items[to].type === "video" || items[selected].type === "video") return;
    [items[selected], items[to]] = [items[to], items[selected]];
    selected = to;
    draw();
    drawPanel();
    commit();
  }
  /** Hoogte die de tekst nodig heeft, gemeten aan wat de editor zelf tekent. */
  function textHeight() {
    const box = canvas.children[selected]?.firstChild;
    return box ? Math.ceil([...box.children].reduce((n, c) => n + c.offsetHeight, 0)) : 0;
  }

  // ---------- Paneel met de eigenschappen ----------

  function set(prop, value, redraw = false) {
    items[selected][prop] = value;
    draft();
    draw();
    if (redraw) drawPanel();
    else checkFit();
    commit(`${prop}${selected}`);
  }
  let uid = 0;
  const labeled = (text, input) => {
    input.id = `fe-p${++uid}`;
    return el("div", {}, el("label", { htmlFor: input.id, textContent: text }), input);
  };
  const choice = (label, prop, options, redraw) => {
    const s = el("select", { onchange: () => set(prop, s.value, redraw) }, ...options.map(([value, textContent]) => el("option", { value, textContent })));
    s.value = items[selected][prop];
    return labeled(label, s);
  };
  const number = (label, prop, min, max) => {
    const n = el("input", { type: "number", min, max, value: items[selected][prop], oninput: () => { const v = Number(n.value); if (n.value !== "" && v >= min && v <= max) set(prop, Math.round(v)); } });
    n.addEventListener("change", () => { n.value = items[selected]?.[prop] ?? n.value; });
    return labeled(label, n);
  };
  const check = (label, prop) => {
    const c = el("input", { type: "checkbox", checked: items[selected][prop], onchange: () => set(prop, c.checked) });
    return el("label", { className: "check" }, c, label);
  };
  function colorField(label, auto) {
    const it = items[selected], own = it.color.startsWith("#");
    const pick = el("input", { type: "color", value: own ? it.color : "#0b5fa5", style: { width: "100%", height: "40px", padding: "2px" }, oninput: () => set("color", pick.value) });
    const s = el("select", { onchange: () => set("color", s.value === "eigen" ? pick.value : s.value, true) },
      ...[...(auto ? [["auto", auto]] : []), ["hoofdkleur", "Hoofdkleur"], ["accent", "Accentkleur"], ["wit", "Wit"], ["donker", "Donker"], ["eigen", "Eigen kleur"]].map(([value, textContent]) => el("option", { value, textContent })));
    s.value = own ? "eigen" : it.color === "auto" && !auto ? "accent" : it.color;
    return el("div", { className: own ? "two" : "" }, labeled(label, s), own ? labeled("Kleur", pick) : null);
  }

  function fields(it) {
    const out = [];
    if (["title", "text", "list"].includes(it.type)) {
      const t = el("textarea", { value: it.text, maxLength: 2000, oninput: () => set("text", t.value) });
      out.push(labeled(it.type === "list" ? "Regels" : "Tekst", t));
      if (it.type === "list") out.push(el("div", { className: "help", textContent: "Eén regel per item. Twee kolommen: links | rechts." }));
      out.push(el("div", { className: "warn", id: "fe-fit", hidden: true }, "De tekst past niet in het vak. ", el("button", { type: "button", className: "secondary", textContent: "Vak passend maken", onclick: fitBox })));
      const align = it.type === "list" ? null : choice("Uitlijnen", "align", [["links", "Links"], ["midden", "Midden"], ["rechts", "Rechts"]]);
      out.push(el("div", { className: "two" }, number("Tekstgrootte", "size", 16, 400), align ?? choice("In het vak", "valign", [["boven", "Boven"], ["midden", "Midden"], ["onder", "Onder"]])));
      if (align) out.push(choice("Hoogte in het vak", "valign", [["boven", "Boven"], ["midden", "Midden"], ["onder", "Onder"]]));
      if (it.type === "text") out.push(check("Vet", "bold"));
      out.push(colorField("Tekstkleur", "Automatisch"));
    } else if (it.type === "shape") {
      out.push(colorField("Kleur", null), number("Dekking (%)", "opacity", 5, 100), choice("Hoeken", "corners", [["huisstijl", "Zoals bij Huisstijl"], ["recht", "Recht"], ["rond", "Helemaal rond"]]));
    } else if (it.type === "logo") {
      if (cfg.logo) out.push(check("Wit vlak achter het logo", "badge"));
      else out.push(el("p", { className: "help", textContent: "Er is nog geen logo gekozen bij Huisstijl. Tot die tijd staat hier de naam van je organisatie." }));
    } else {
      const video = it.type === "video", list = video ? cfg.videos : cfg.images;
      if (video) {
        const s = el("select", { onchange: () => set("media", s.value || null) }, el("option", { value: "", textContent: "Geen" }), ...list.map((m) => el("option", { value: m.id, textContent: m.name })));
        s.value = it.media ?? "";
        out.push(labeled("Video", s), el("div", { className: "help", textContent: "Speelt zonder geluid en ligt altijd bovenop. De dia duurt zo lang als de video, tenzij je onderaan een duur invult." }));
      } else if (list.length) {
        out.push(el("label", { textContent: "Kies een afbeelding" }), el("div", { className: "fe-pics" }, ...list.map((m) =>
          el("button", { type: "button", title: m.name, "aria-label": m.name, "aria-pressed": String(m.id === it.media), onclick: (e) => {
            for (const b of e.currentTarget.parentNode.children) b.setAttribute("aria-pressed", String(b === e.currentTarget));
            set("media", m.id);
          } }, el("img", { src: `/media/${m.id}`, alt: "", loading: "lazy" })))));
      }
      out.push(el("div", { className: "help" }, `Nieuwe ${video ? "video's" : "afbeeldingen"} upload je bij `, el("a", { href: "/media", target: "_blank", textContent: "Media" }), "; ververs daarna deze pagina (sla eerst op)."));
      out.push(choice(video ? "Video in het vak" : "Afbeelding in het vak", "fit", [["vullen", "Vak vullen (randen vallen weg)"], ["passend", "Helemaal tonen"]]));
      out.push(check("Hoeken, rand en schaduw van de huisstijl", "frame"));
    }
    return out;
  }

  function fitBox() {
    const it = items[selected];
    it.h = clamp(textHeight() + Math.round(it.size * 0.2), MIN, H);
    it.y = clamp(it.y, 0, H - it.h);
    draw();
    drawPanel();
    commit();
  }
  function checkFit() {
    const warn = document.getElementById("fe-fit");
    if (warn && items[selected]) warn.hidden = textHeight() <= items[selected].h + 4;
  }

  function drawPanel() {
    const it = items[selected];
    const btn = (textContent, onclick, disabled = false, className = "secondary") => el("button", { type: "button", className, textContent, onclick, disabled });
    const list = el("ul", { className: "fe-list" }, ...items.map((o, i) => el("li", {}, el("button", { type: "button", textContent: describe(o), "aria-pressed": String(i === selected), onclick: () => select(i) }))).reverse());
    if (it) {
      const top = it.type === "video";
      const spot = el("details", {}, el("summary", { className: "help", textContent: "Precieze plek en maat" }), el("div", { className: "four" },
        ...[["Links", "x"], ["Boven", "y"], ["Breed", "w"], ["Hoog", "h"]].map(([l, p]) => {
          const n = el("input", { type: "number", value: it[p], onchange: () => {
            const v = Math.round(Number(n.value) || 0);
            if (p === "w") it.w = clamp(v, minSize(it), W);
            else if (p === "h") it.h = clamp(v, minSize(it), H);
            else it[p] = v;
            it.x = clamp(it.x, 0, W - it.w);
            it.y = clamp(it.y, 0, H - it.h);
            n.value = it[p];
            draw();
            checkFit();
            commit();
          } });
          return labeled(l, n);
        })));
      panel.replaceChildren(el("h3", { textContent: NAMES[it.type] }), ...fields(it), phone.matches ? "" : spot,
        el("div", { className: "acts" },
          btn("Naar voren", () => reorder(1), top || !items[selected + 1] || items[selected + 1].type === "video"),
          btn("Naar achteren", () => reorder(-1), top || selected === 0),
          btn("Dupliceren", copy, top),
          btn("Weghalen", remove, false, "danger")),
        el("hr"), el("h3", { textContent: "Onderdelen" }), list);
      checkFit();
    } else {
      panel.replaceChildren(el("h3", { textContent: "Onderdelen" }), el("div", { className: "help", textContent: phone.matches
        ? "Tik op een onderdeel om de inhoud aan te passen. Verslepen kan op een computer of tablet."
        : items.length ? "Klik op een onderdeel om het te wijzigen, of sleep het. Het bovenste in de lijst ligt vooraan." : "Zet met de knoppen hierboven een onderdeel op de dia." }), list);
    }
  }

  // Enter in een klein invoervak van het paneel mag het formulier niet versturen.
  panel.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("input")) e.preventDefault(); });
  // Een andere achtergrond of opmaak: ook de lege dia onder de onderdelen opnieuw ophalen.
  for (const ev of ["input", "change"])
    form.addEventListener(ev, (e) => {
      if (root.contains(e.target)) return;
      dirty = true;
      if (!e.target.name?.startsWith("f_")) return;
      renderLater();
      clearTimeout(form.stageTimer);
      form.stageTimer = setTimeout(loadStage, 300);
    });
  let leaving = false;
  form.addEventListener("submit", () => { sync(); leaving = true; });
  addEventListener("beforeunload", (e) => { if (dirty && !leaving) e.preventDefault(); });
  new ResizeObserver(() => drawOver()).observe(stage);
  phone.addEventListener("change", drawPanel);
  document.fonts?.ready.then(checkFit);

  draw();
  drawPanel();
  history();
  loadStage();
  render();
})();
