// Tiny DOM helper: h("div.card", {onclick}, "text", child). Text is always set via text nodes (never innerHTML).
export function h(tag, attrs, ...children) {
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name || "div");
  if (classes.length) el.className = classes.join(" ");
  if (attrs && (typeof attrs !== "object" || attrs instanceof Node || Array.isArray(attrs))) { children.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className = [el.className, v].filter(Boolean).join(" ");
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "value" || k === "checked" || k === "disabled" || k === "selected") el[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  append(el, children);
  return el;
}
export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

const NS = "http://www.w3.org/2000/svg";
const ICONS = {
  check: "M3.5 8.4l3 3 6-6.6",
  cross: "M4.5 4.5l7 7M11.5 4.5l-7 7",
  shield: "M8 1.8l5 1.9v4c0 3-2.2 5.2-5 6.5-2.8-1.3-5-3.5-5-6.5v-4z M5.6 8.2l1.6 1.6 3.2-3.4",
  alert: "M8 2.4l6 10.6H2z M8 6.8v2.8 M8 11.4v.2",
  info: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12z M8 7.2v3.6 M8 5.2v.2",
  up: "M4 10l4-4 4 4",
  down: "M4 6l4 4 4-4",
  chevronRight: "M6 4l4 4-4 4",
  trash: "M3.5 4.5h9 M6 4.5v-2h4v2 M5 4.5l.5 9h5l.5-9",
  plus: "M8 3.2v9.6M3.2 8h9.6",
  menu: "M2.5 4.5h11M2.5 8h11M2.5 11.5h11",
  close: "M4 4l8 8M12 4l-8 8",
  external: "M9 3h4v4 M13 3L7.5 8.5 M11 9.5v3H3.5V5h3",
  flask: "M6 2.5h4 M7 2.5v3.6l-3.6 5.9a1 1 0 0 0 .85 1.5h7.5a1 1 0 0 0 .85-1.5L9 6.1V2.5",
  phone: "M5 2.2h6a1 1 0 0 1 1 1v9.6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z M7.5 11.8h1",
};
export function icon(name, size = 15) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", ICONS[name] ?? "");
  svg.append(p);
  return svg;
}
export function toast(message) {
  const t = h("div.toast", { role: "status" }, message);
  document.body.append(t);
  setTimeout(() => t.remove(), 4500);
}
