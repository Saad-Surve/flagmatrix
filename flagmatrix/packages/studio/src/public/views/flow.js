// Flow builder: the steps a visitor takes, in plain terms. Power users can paste JSON instead.
import { h, clear, icon } from "../dom.js";
import { flowSummary } from "../describe.js";
import { stepper } from "./parts.js";

const KINDS = [
  { action: "goto", name: "Open page", target: "Page path", targetPlaceholder: "/menu" },
  { action: "click", name: "Click", target: "Element test id", targetPlaceholder: "add-to-cart-0" },
  { action: "fill", name: "Type", target: "Element test id", targetPlaceholder: "email", text: "Text to type", textPlaceholder: "me@example.com" },
  { action: "expectVisible", name: "Check it is visible", target: "Element test id", targetPlaceholder: "order-confirmed" },
  { action: "expectText", name: "Check text", target: "Element test id", targetPlaceholder: "order-total", text: "Expected text", textPlaceholder: "$12.00" },
];
const kindOf = (action) => KINDS.find((k) => k.action === action) ?? KINDS[1];
const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "flow";

function toRows(flow) {
  return (flow?.steps ?? []).map((s) => ({
    action: s.action, label: s.label ?? "",
    target: s.action === "goto" ? s.path : s.target?.testId ?? s.target?.id ?? s.target?.css ?? "",
    targetKind: s.target?.testId !== undefined || s.action === "goto" ? "testId" : s.target?.id !== undefined ? "id" : "css",
    text: s.text ?? "",
  }));
}
function fromRows(rows) {
  return rows.map((r) => {
    const label = r.label.trim() || undefined;
    if (r.action === "goto") return { action: "goto", path: r.target.trim() || "/" };
    const target = { [r.targetKind ?? "testId"]: r.target.trim() };
    const step = { action: r.action, target, ...(r.action === "fill" || r.action === "expectText" ? { text: r.text } : {}) };
    return label ? { ...step, label } : step;
  });
}

export async function flowView(ctx, { id }) {
  const detail = await ctx.api(`/api/apps/${encodeURIComponent(id)}`);
  const existing = detail.settings.flows[0] ?? detail.matrix?.flows?.[0];
  const model = {
    label: existing?.label ?? "Checkout", description: existing?.description ?? "",
    rows: existing ? toRows(existing) : [
      { action: "goto", target: "/", label: "", text: "", targetKind: "testId" },
      { action: "click", target: "", label: "", text: "", targetKind: "testId" },
    ],
    jsonMode: false, json: "",
  };
  const readOnly = detail.app.managed;
  const root = h("div");
  const builder = h("div");
  const summary = h("p.flow-inline", { "aria-live": "polite" });
  const errorHost = h("div");

  const flowObject = () => ({ id: existing?.id ?? slug(model.label), label: model.label.trim() || "Flow", ...(model.description.trim() ? { description: model.description.trim() } : {}), steps: fromRows(model.rows) });
  const refreshSummary = () => {
    clear(summary);
    const text = model.rows.length ? flowSummary(flowObject()) : "";
    summary.append(...(text ? text.split(" → ").flatMap((p, i) => (i ? [h("span.arrow", "→"), p] : [p])) : [h("span.muted", "Add a step to begin")]));
  };

  function row(r, i) {
    const k = kindOf(r.action);
    const move = (d) => { const j = i + d; if (j < 0 || j >= model.rows.length) return; [model.rows[i], model.rows[j]] = [model.rows[j], model.rows[i]]; renderBuilder(); };
    const typeSel = h("select.f-type", { "aria-label": `Step ${i + 1} action`, onchange: (e) => { r.action = e.target.value; renderBuilder(); } }, KINDS.map((x) => h("option", { value: x.action, selected: x.action === r.action }, x.name)));
    const target = h("input.f-a", { type: "text", "aria-label": `Step ${i + 1} ${k.target.toLowerCase()}`, placeholder: k.targetPlaceholder, value: r.target, oninput: (e) => { r.target = e.target.value; refreshSummary(); }, spellcheck: "false", autocomplete: "off" });
    const text = k.text ? h("input.f-b", { type: "text", "aria-label": `Step ${i + 1} ${k.text.toLowerCase()}`, placeholder: k.textPlaceholder, value: r.text, oninput: (e) => (r.text = e.target.value) }) : null;
    if (!k.text) target.style.gridColumn = "span 2";
    const label = h("input.f-label", { type: "text", "aria-label": `Step ${i + 1} name`, placeholder: "Step label for reports, e.g. Add to cart", value: r.label, oninput: (e) => { r.label = e.target.value; refreshSummary(); } });
    return h("li.step-row", typeSel, target, text,
      h("div.row-actions",
        h("button.icon-btn", { type: "button", "aria-label": `Move step ${i + 1} up`, disabled: i === 0, onclick: () => move(-1) }, icon("up")),
        h("button.icon-btn", { type: "button", "aria-label": `Move step ${i + 1} down`, disabled: i === model.rows.length - 1, onclick: () => move(1) }, icon("down")),
        h("button.icon-btn", { type: "button", "aria-label": `Remove step ${i + 1}`, onclick: () => { model.rows.splice(i, 1); renderBuilder(); } }, icon("trash"))),
      label);
  }

  function renderBuilder() {
    clear(builder);
    if (model.jsonMode) {
      const ta = h("textarea", { "aria-label": "Flow as JSON", spellcheck: "false", oninput: (e) => (model.json = e.target.value) });
      ta.value = model.json;
      builder.append(h("div.field", h("label", "Flow JSON"), h("p.hint", ["A flow object or list of steps in ", h("code", "matrix.json"), " format."]), ta));
    } else {
      builder.append(
        h("ol.steps-edit", model.rows.map(row)),
        h("div", { style: { marginTop: "8px" } }, h("button.btn.sm", { type: "button", onclick: () => { model.rows.push({ action: "click", target: "", label: "", text: "", targetKind: "testId" }); renderBuilder(); builder.querySelector(".step-row:last-child .f-a")?.focus(); } }, icon("plus", 14), "Add a step")));
    }
    refreshSummary();
  }

  function toJsonMode(on) {
    if (on) { model.json = JSON.stringify(flowObject(), null, 2); model.jsonMode = true; renderBuilder(); return; }
    try {
      const flow = parseJson(model.json, flowObject());
      model.label = flow.label; model.description = flow.description ?? ""; model.rows = toRows(flow); model.jsonMode = false; renderBuilder(); clear(errorHost);
    } catch (e) { clear(errorHost).append(h("div.notice.error", { role: "alert" }, icon("cross", 15), h("div.notice-title", "Invalid JSON"), h("div.notice-body", e.message))); }
  }
  function parseJson(text, base) {
    let v;
    try { v = JSON.parse(text); } catch (e) { throw new Error(`That is not valid JSON: ${e.message}`); }
    if (Array.isArray(v) && v.length && v.every((x) => x.action)) v = { ...base, steps: v };
    else if (Array.isArray(v)) v = v[0];
    if (!v?.steps?.length) throw new Error("A flow needs at least one step.");
    return { id: v.id ?? base.id, label: v.label ?? base.label, description: v.description, steps: v.steps };
  }

  const save = h("button.btn.primary", { type: "button", onclick: async () => {
    clear(errorHost);
    let flow;
    try { flow = model.jsonMode ? parseJson(model.json, flowObject()) : flowObject(); } catch (e) {
      errorHost.append(h("div.notice.error", { role: "alert" }, icon("cross", 15), h("div.notice-title", "Invalid flow"), h("div.notice-body", e.message)));
      return;
    }
    const bad = !model.jsonMode && model.rows.findIndex((r) => r.action !== "goto" && !r.target.trim());
    if (bad >= 0) {
      errorHost.append(h("div.notice.error", { role: "alert" }, icon("cross", 15), h("div.notice-title", "Missing target"), h("div.notice-body", `Step ${bad + 1} needs an element test id (data-testid on your page).`)));
      return;
    }
    if (!flow.steps.length) {
      errorHost.append(h("div.notice.error", { role: "alert" }, icon("cross", 15), h("div.notice-title", "No steps"), h("div.notice-body", "Add at least one step.")));
      return;
    }
    save.disabled = true;
    try {
      await ctx.api(`/api/apps/${encodeURIComponent(id)}`, { method: "PUT", body: { flows: [flow] } });
      ctx.go(`#/app/${encodeURIComponent(id)}/review`);
    } catch (e) {
      errorHost.append(h("div.notice.error", { role: "alert" }, icon("cross", 15), h("div.notice-title", "Save failed"), h("div.notice-body", e.message)));
      save.disabled = false;
    }
  } }, "Save flow and review versions");

  if (readOnly) {
    return h("div",
      h("div.page-head", h("div.page-head-main", h("h1", "Flow"), h("p.page-meta", "This app's flow is managed in flagmatrix.yml. Edit that file and restart FlagMatrix to change it."))),
      h("div.section-stack", h("p.flow-inline", detail.flows[0]?.summary ?? ""), h("div", h("a.btn", { href: `#/app/${encodeURIComponent(id)}` }, "Back to app"))));
  }

  const nameInput = h("input", { type: "text", id: "flow-name", value: model.label, oninput: (e) => { model.label = e.target.value; refreshSummary(); } });
  root.append(
    h("div.page-head", h("div.page-head-main",
      h("h1", "What should a visitor do?"),
      h("p.page-meta", "Describe the journey that must keep working in every version, such as adding an item to the cart and placing an order."))),
    h("div", { style: { marginTop: "20px" } }, stepper(3)),
    h("div.form", { style: { marginTop: "28px", maxWidth: "860px" } },
      h("div.field", h("label", { for: "flow-name" }, "Flow name"), nameInput),
      h("div.field", h("div.label", "Steps"), h("p.hint", ["Target elements by their ", h("code", "data-testid"), ". Give key steps a short label for reports."]), builder),
      h("div.field", h("div.label", "FlagMatrix will check"), summary),
      errorHost,
      h("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap" } },
        save,
        h("button.btn", { type: "button", onclick: () => toJsonMode(!model.jsonMode) }, model.jsonMode ? "Back to step builder" : "Paste JSON instead"))));
  renderBuilder();
  return root;
}
