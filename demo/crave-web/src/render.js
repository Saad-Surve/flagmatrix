import { PERSONAS } from "./flags.js";
import { MENU } from "./menu.js";

const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const json = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

const CHECKOUT_COPY = {
  classic: { cta: "Checkout", eyebrow: "Almost there", title: "Review your order" },
  express_sheet: { cta: "Express checkout", eyebrow: "One quick step", title: "Express checkout" },
  split_pay: { cta: "Checkout · Split Pay", eyebrow: "Pay in parts", title: "Split the good stuff" },
};

export function renderPage({ config, eta, clientConfig }) {
  const flow = config.checkoutFlow;
  const copy = CHECKOUT_COPY[flow];
  const express = flow === "express_sheet";
  const cards = MENU.map((item, i) => `
      <article class="card" data-category="${esc(item.category)}">
        <div class="art tone-${item.tone}" role="img" aria-label="${esc(item.name)}"><span>${item.emoji}</span><small>${esc(item.category)}</small></div>
        <div class="card-body">
          <h3>${esc(item.name)}</h3>
          <p>${esc(item.description)}</p>
          <div class="card-foot">
            <strong>₹${item.price}</strong>
            <div class="stepper" data-item="${i}">
              <button class="step minus" aria-label="Remove one ${esc(item.name)}" data-minus="${i}" hidden>−</button>
              <span class="qty" data-qty="${i}" hidden>0</span>
              <button class="step plus" data-testid="add-to-cart-${i}" data-plus="${i}" aria-label="Add ${esc(item.name)} to cart">+</button>
            </div>
          </div>
        </div>
      </article>`).join("");
  const categories = ["All", ...new Set(MENU.map((m) => m.category))];
  const deliveryPill = eta
    ? `<div class="pill"><span class="ico">⏱</span><b>${eta.etaMins} min</b> · ${esc(eta.etaLabel)}</div><div class="pill"><span class="ico">🛵</span>Delivery <b>${eta.deliveryFee ? `₹${eta.deliveryFee}` : "Free"}</b></div>`
    : `<div class="pill"><span class="ico">⏱</span>Delivery time updating…</div>`;
  const surge = config.surgeBanner
    ? `<div class="surge" role="status"><span>⚡</span><div><b>Metro is buzzing</b><small>High demand right now — a small surge fee applies to orders.</small></div><i>LIVE</i></div>`
    : "";
  const loyalty = config.loyaltyUpsell
    ? `<aside class="loyalty-bar" data-testid="loyalty-upsell-bar" data-fm-label="Loyalty upsell bar" aria-label="Loyalty upsell bar"><span class="spark">✳</span><div><b>Crave Pro: free delivery on every order</b><small>Try 30 days free · cancel anytime</small></div><button class="join" aria-label="See Crave Pro rewards">Join</button></aside>`
    : "";
  const previewTag = config.slot ? `<div class="pill ghost">Preview · ${esc(config.slot)}</div>` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Crave — good food, on your way</title><link rel="stylesheet" href="/static/styles.css"></head>
<body class="flow-${flow}">
<header class="topbar">
  <div class="brand">crave<em>.</em><small>GOOD FOOD, ON YOUR WAY</small></div>
  <div class="top-actions">
    <span class="location">⌖ Indiranagar, Bengaluru</span>
    <label class="persona-wrap" title="Demo only: switch the user type"><span>Viewing as</span>
      <select class="persona" id="persona" aria-label="Demo user type">${Object.entries(PERSONAS).map(([id, p]) => `<option value="${id}"${id === config.personaId ? " selected" : ""}>${esc(p.label)}</option>`).join("")}</select></label>
    <button class="avatar" aria-label="Account">M</button>
  </div>
</header>
<main>
  <section class="hero">
    <div><div class="eyebrow">Good things are cooking</div><h1>Your next<br>great bite.</h1><p>Small-batch favourites, made fresh and delivered fast. Pick your mood; we’ll handle the rest.</p></div>
    <div class="hero-art" role="img" aria-label="Freshly made burger"><span>🍔</span></div>
  </section>
  <div class="meta">${deliveryPill}<div class="pill"><span class="ico">★</span>4.9 rating</div>${previewTag}</div>
  ${surge}
  <section class="section">
    <div class="section-head"><div><h2>Today’s cravings</h2><p>Fresh picks from the Crave kitchen</p></div></div>
    <div class="chips" role="tablist">${categories.map((c, i) => `<button class="chip${i === 0 ? " on" : ""}" data-chip="${esc(c)}">${esc(c)}</button>`).join("")}</div>
    <div class="grid">${cards}</div>
  </section>
</main>
<aside class="cart-bar" id="cart-bar"><span class="count" id="cart-count">0</span><div class="info"><b id="cart-title">Your cart</b><small id="cart-total">₹0 · taxes included</small></div><button class="btn primary" data-testid="open-checkout" aria-label="${esc(copy.cta)}">${esc(copy.cta)} &nbsp;→</button></aside>
${loyalty}
<div class="shade${express ? " express" : ""}" id="checkout">
  <section class="panel${express ? " express" : ""}" role="dialog" aria-modal="true" aria-label="Checkout">
    <button class="close" id="close-checkout" aria-label="Close checkout">×</button>
    <div id="checkout-body">
      <div class="eyebrow">${esc(copy.eyebrow)}</div>
      <h2>${esc(copy.title)}</h2>
      <p class="sub">Fresh from the Crave kitchen, on its way to you.</p>
      <div class="eta-card" id="eta-card"><div><b>Delivery</b><small id="eta-line">—</small></div><b id="eta-fee">—</b></div>
      <ul class="lines" id="lines"></ul>
      <dl class="totals" id="totals"></dl>
      <div class="pay" id="pay"></div>
      <div class="error" id="quote-error" role="alert" hidden></div>
      <button class="btn primary place" data-testid="place-order" aria-label="Place order" id="place-order">Place order</button>
    </div>
    <div class="confirmed" data-testid="order-confirmed" id="order-confirmed" hidden>
      <div class="tick">✓</div><h2>Order confirmed</h2><p>Order <b id="order-id"></b> is being prepared. Arriving in <b id="order-eta"></b>.</p>
    </div>
  </section>
</div>
<div class="toast" id="toast" role="status"></div>
<script id="crave-config" type="application/json">${json({ menu: MENU, flow, client: clientConfig })}</script>
<script src="/vendor/flagsmith.js"></script>
<script src="/static/app.js"></script>
</body></html>`;
}
