// Pulse billing page. Flags are evaluated in the browser with the official
// Flagsmith SDK: pricing_layout (cards | table | compact), sales_contact_gate
// and annual_discount_banner.
const cfg = window.PULSE_CONFIG;

const PERSONAS = {
  startup_free: { label: "Startup", traits: { plan: "free", seats: 3 }, plan: "Free" },
  team_pro: { label: "Team", traits: { plan: "pro", seats: 12 }, plan: "Pro" },
  enterprise_trial: { label: "Enterprise", traits: { plan: "trial", seats: 120 }, plan: "Trial" },
};
const PLANS = [
  { id: "starter", name: "Starter", price: 0, blurb: "For side projects", features: ["5 monitors", "1 status page", "Email alerts"] },
  { id: "team", name: "Team", price: 29, blurb: "For growing squads", features: ["100 monitors", "5 status pages", "Slack and PagerDuty", "90-day history"] },
  { id: "business", name: "Business", price: 79, blurb: "For critical services", features: ["Unlimited monitors", "SSO and audit log", "99.99% SLA", "Priority support"] },
];

const $ = (selector) => document.querySelector(selector);
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } },
};

const params = new URLSearchParams(location.search);
let personaId = params.get("persona") ?? store.get("pulse_persona") ?? "startup_free";
if (!PERSONAS[personaId]) personaId = "startup_free";
store.set("pulse_persona", personaId);
let visitor = store.get("pulse_uid");
if (!visitor) { visitor = `pulse-${Math.random().toString(36).slice(2, 10)}`; store.set("pulse_uid", visitor); }

const state = { layout: "cards", gate: false, annualBanner: false, selected: null, confirmed: null };

$("#persona").value = personaId;
$("#persona").addEventListener("change", (event) => {
  store.set("pulse_persona", event.target.value);
  const next = new URL(location.href);
  next.searchParams.delete("persona");
  location.href = next.toString();
});

async function loadFlags() {
  const fs = window.flagsmith;
  if (!fs || !cfg.environmentID) return;
  try {
    await fs.init({
      environmentID: cfg.environmentID,
      api: cfg.api,
      identity: visitor,
      traits: PERSONAS[personaId].traits,
      cacheFlags: false,
      enableAnalytics: false,
    });
    const layout = fs.getValue("pricing_layout");
    if (["cards", "table", "compact"].includes(layout) && fs.hasFeature("pricing_layout")) state.layout = layout;
    state.gate = fs.hasFeature("sales_contact_gate");
    state.annualBanner = fs.hasFeature("annual_discount_banner");
  } catch (error) {
    console.warn("Flagsmith unavailable, using defaults", error);
  }
}

function planAction(plan) {
  const on = state.selected === plan.id;
  return `<button class="btn ${on ? "btn-on" : "btn-ghost"}" data-testid="choose-plan-${plan.id}" aria-pressed="${on}" data-plan="${plan.id}">${on ? "Selected" : plan.price === 0 ? "Stay on Starter" : `Choose ${plan.name}`}</button>`;
}

function renderPlans() {
  if (state.layout === "table") {
    const rows = PLANS.map((p) => `<tr class="${state.selected === p.id ? "row-on" : ""}"><th scope="row">${p.name}<small>${p.blurb}</small></th><td class="num">${p.price ? `$${p.price}` : "Free"}<small>per seat / mo</small></td><td>${p.features.join(" · ")}</td><td>${planAction(p)}</td></tr>`).join("");
    return `<table class="plans-table" data-testid="plans-table"><thead><tr><th>Plan</th><th>Price</th><th>Includes</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  if (state.layout === "compact") {
    const rows = PLANS.map((p) => `<li class="${state.selected === p.id ? "row-on" : ""}"><div><strong>${p.name}</strong><span>${p.price ? `$${p.price}/seat` : "Free"}</span></div>${planAction(p)}</li>`).join("");
    return `<ul class="plans-compact" data-testid="plans-compact">${rows}</ul>`;
  }
  const cards = PLANS.map((p) => `<article class="card ${state.selected === p.id ? "card-on" : ""} ${p.id === "team" ? "card-pop" : ""}"><h3>${p.name}</h3><p class="blurb">${p.blurb}</p><p class="price">${p.price ? `$${p.price}` : "Free"}<small>${p.price ? " / seat / mo" : ""}</small></p><ul>${p.features.map((f) => `<li>${f}</li>`).join("")}</ul>${planAction(p)}</article>`).join("");
  return `<div class="plans-cards" data-testid="plans-cards">${cards}</div>`;
}

function upgradeButton() {
  const plan = PLANS.find((p) => p.id === state.selected);
  const ready = Boolean(plan) && plan.price > 0;
  // Large workspaces on a trial are routed to sales. The compact layout was
  // built before that gate existed and swaps the button for a disabled one.
  if (state.gate && state.layout === "compact") {
    return `<button class="btn btn-primary" data-testid="upgrade-button" disabled aria-label="Upgrade">Contact sales</button>`;
  }
  return `<button class="btn btn-primary" data-testid="upgrade-button" ${ready ? "" : "disabled"}>Upgrade${plan && ready ? ` to ${plan.name}` : ""}</button>`;
}

function render() {
  const persona = PERSONAS[personaId];
  const plan = PLANS.find((p) => p.id === state.selected);
  const seats = persona.traits.seats;
  const total = plan ? plan.price * seats : 0;
  $("#workspace-line").textContent = `${persona.label} workspace · ${persona.plan} plan · ${seats} seats`;
  const banners = [];
  if (state.gate) banners.push(`<div class="banner banner-sales" data-testid="sales-gate-banner" data-fm-label="Sales contact notice" role="note"><strong>Large workspace.</strong> Workspaces with 50+ seats get volume pricing from our sales team.</div>`);
  if (state.annualBanner) banners.push(`<div class="banner banner-promo" data-testid="annual-banner" role="note"><strong>Save 20%</strong> when you pay annually.</div>`);
  const summary = state.confirmed
    ? `<div class="confirm" data-testid="upgrade-confirmed" role="status"><span class="tick">✓</span><div><strong>You're on ${esc(state.confirmed.name)}.</strong><p>${state.confirmed.seats} seats, $${state.confirmed.total}/month. A receipt is on its way.</p></div></div>`
    : `<div class="summary" data-testid="order-summary"><div><span class="muted">Selected plan</span><strong data-testid="summary-plan">${plan ? plan.name : "None yet"}</strong></div><div><span class="muted">${seats} seats</span><strong data-testid="summary-total">${plan ? `$${total} / mo` : "-"}</strong></div>${upgradeButton()}</div>`;
  $("#app").innerHTML = `${banners.join("")}${renderPlans()}${summary}`;
  document.querySelectorAll("[data-plan]").forEach((button) => button.addEventListener("click", () => { state.selected = button.dataset.plan; render(); }));
  const upgrade = $('[data-testid="upgrade-button"]');
  if (upgrade) upgrade.addEventListener("click", () => {
    if (!plan || upgrade.disabled) return;
    state.confirmed = { name: plan.name, seats, total };
    render();
  });
}

loadFlags().finally(render);
