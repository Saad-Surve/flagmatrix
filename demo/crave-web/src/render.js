import { PERSONAS } from "./flags.js";
import { buildBehindTheScenes } from "./explain.js";
import { MENU } from "./menu.js";

const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const json = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

const CHECKOUT_COPY = {
  classic: {
    cta: "Review & checkout",
    mobileCta: "Checkout",
    modeLabel: "Classic review",
    title: "Review your order",
    sub: "Confirm items, delivery speed, and how you want to pay.",
  },
  express_sheet: {
    cta: "Express checkout",
    mobileCta: "Express pay",
    modeLabel: "Express sheet",
    title: "Express checkout",
    sub: "One-tap confirmation with your fastest local courier.",
  },
  split_pay: {
    cta: "Checkout with Split Pay",
    mobileCta: "Split Pay",
    modeLabel: "Split Pay (3×)",
    title: "Split Pay in 3",
    sub: "Pay in three interest-free weekly parts on qualifying orders.",
  },
};

const ICON_PIN = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>`;
const ICON_CLOCK = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`;
const ICON_BOLT = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>`;
const ICON_BAG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>`;
const ICON_SLIDERS = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/></svg>`;
const ICON_SPARK = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.8L20 10.5l-5.1 3.7L16.8 20 12 16.5 7.2 20l1.9-5.8L4 10.5l6.1-1.7Z"/></svg>`;

function renderDietaryMark(dietary) {
  const isVeg = dietary === "veg";
  return `<span class="dietary ${isVeg ? "veg" : "nonveg"}" title="${isVeg ? "Vegetarian" : "Contains meat or egg"}" aria-label="${isVeg ? "Vegetarian" : "Non-vegetarian"}"><i></i></span>`;
}

function renderBehindTheScenesDrawer(bts) {
  const { visitor, flags } = bts;
  const traitChips = Object.entries(visitor.traits)
    .map(([k, v]) => `<span class="bts-trait"><code>${esc(k)}</code><span>${esc(String(v))}</span></span>`)
    .join("");
  const segmentBadges = visitor.segments.matched.length
    ? visitor.segments.matched
        .map((seg, i) => `<span class="bts-seg${i === 0 ? " active" : ""}">${esc(seg.name)}${i === 0 && visitor.segments.matched.length > 1 ? " (priority win)" : ""}</span>`)
        .join("")
    : `<span class="bts-seg none">No segment matched</span>`;
  const flagRows = flags
    .map(
      (f) => `
      <li class="bts-flag">
        <div class="bts-flag-head">
          <div>
            <strong>${esc(f.label)}</strong>
            <code class="bts-key">${esc(f.key)}</code>
          </div>
          <span class="bts-val tone-${esc(f.stateTone)}">${esc(f.valueText)}</span>
        </div>
        <p class="bts-why">${esc(f.why)}</p>
        <div class="bts-reader">Evaluated by ${esc(f.reader)}</div>
      </li>`,
    )
    .join("");

  return `
<div class="bts-backdrop" id="bts-backdrop" hidden></div>
<aside class="bts-drawer" id="bts-drawer" role="dialog" aria-modal="true" aria-label="Behind the scenes: Flagsmith evaluation" hidden>
  <div class="bts-head">
    <div>
      <div class="bts-title-row">
        <h2>Behind the scenes</h2>
        <span class="bts-live-pill"><i aria-hidden="true"></i>${esc(visitor.source)}</span>
      </div>
      <p>Live feature flags and segments shaping this screen right now.</p>
    </div>
    <button class="btn secondary btn-sm bts-close" id="bts-close" type="button" aria-label="Close behind the scenes panel">×</button>
  </div>
  <div class="bts-scroll">
    <section class="bts-section">
      <h3>Current visitor</h3>
      <div class="bts-visitor-card">
        <div class="bts-visitor-top">
          <strong>${esc(visitor.personaLabel)}</strong>
          <code class="bts-id">${esc(visitor.identifier)}</code>
        </div>
        <div class="bts-traits">${traitChips}</div>
        <div class="bts-segments-row">
          <span class="bts-sublabel">Flagsmith segments</span>
          <div class="bts-segs">${segmentBadges}</div>
        </div>
        <p class="bts-note">${esc(visitor.segments.priorityNote)}</p>
      </div>
    </section>
    <section class="bts-section">
      <div class="bts-sec-head">
        <h3>Flags shaping this page</h3>
        <span>${flags.length} live flags</span>
      </div>
      <ul class="bts-flag-list">${flagRows}</ul>
    </section>
    <p class="bts-footer-note">Values come live from self-hosted Flagsmith across Node SSR, the Java pricing service, and the browser SDK. Switch “Viewing as” in the header to compare segments.</p>
  </div>
</aside>`;
}

export function renderPage({ config, eta, clientConfig }) {
  const flow = config.checkoutFlow;
  const copy = CHECKOUT_COPY[flow] ?? CHECKOUT_COPY.classic;
  const express = flow === "express_sheet";
  const bts = buildBehindTheScenes({ config, eta });

  const deliverySummary = eta
    ? `${eta.etaMins} min · ${eta.etaLabel}`
    : `${config.deliveryConfig?.etaMins ?? 38} min · ${config.deliveryConfig?.label ?? "Standard"}`;
  const deliveryFeeText = eta
    ? (eta.deliveryFee ? `₹${eta.deliveryFee} delivery` : "Free delivery")
    : (config.deliveryConfig?.fee ? `₹${config.deliveryConfig.fee} delivery` : "Free delivery");

  const pricingSummary = (() => {
    const parts = [];
    if (config.memberDiscount?.enabled && config.memberDiscount.discountPct > 0) {
      parts.push(`${config.memberDiscount.discountPct}% Pro savings`);
    }
    if (config.surgeBanner) {
      parts.push(`₹${config.surgeFee} surge active`);
    }
    if (!parts.length) {
      parts.push(bts.visitor.segments.active?.id === "vip_beta" ? "Beta perks · surge waived" : "Standard menu pricing");
    }
    return parts.join(" · ");
  })();

  const cards = MENU.map(
    (item, i) => `
      <article class="dish-card" data-category="${esc(item.category)}">
        <div class="dish-media">
          <img src="${esc(item.image)}" alt="${esc(item.name)}" width="120" height="120" loading="${i < 4 ? "eager" : "lazy"}">
        </div>
        <div class="dish-body">
          <div class="dish-meta-row">
            ${renderDietaryMark(item.dietary)}
            <span class="dish-tag">${esc(item.tag)}</span>
            <span class="dish-prep">${item.prepMins} min</span>
          </div>
          <h3>${esc(item.name)}</h3>
          <p>${esc(item.description)}</p>
          <div class="dish-foot">
            <strong class="dish-price">₹${item.price}</strong>
            <div class="stepper" data-item="${i}">
              <button class="btn secondary btn-sm step minus" type="button" aria-label="Remove one ${esc(item.name)}" data-minus="${i}" hidden>−</button>
              <span class="qty" data-qty="${i}" hidden>0</span>
              <button class="btn secondary btn-sm step plus" type="button" data-testid="add-to-cart-${i}" data-plus="${i}" aria-label="Add ${esc(item.name)} to cart">
                <span class="plus-glyph">+</span><span class="plus-word">Add</span>
              </button>
            </div>
          </div>
        </div>
      </article>`,
  ).join("");

  const categories = ["All", ...new Set(MENU.map((m) => m.category))];
  const surge = config.surgeBanner
    ? `<div class="surge-banner" role="status">
         <span class="surge-ico">${ICON_BOLT}</span>
         <div class="surge-copy">
           <strong>High metro demand right now</strong>
           <span>A ₹${config.surgeFee} surge fee applies to orders in this zone.</span>
         </div>
         <span class="surge-note">Waived for Pro &amp; Beta</span>
       </div>`
    : "";

  const loyalty = config.loyaltyUpsell
    ? `<aside class="loyalty-bar" data-testid="loyalty-upsell-bar" data-fm-label="Loyalty upsell bar" aria-label="Loyalty upsell bar">
         <span class="loyalty-spark" aria-hidden="true">${ICON_SPARK}</span>
         <div class="loyalty-copy">
           <strong>Crave Pro: free delivery, zero surge &amp; 10% off</strong>
           <span>30-day free trial · cancel anytime</span>
         </div>
         <button class="btn secondary btn-md loyalty-cta" id="try-pro-btn" type="button" aria-label="Switch to Crave Pro preview">Try Pro</button>
       </aside>`
    : "";

  const activeSegLabel = bts.visitor.segments.active
    ? bts.visitor.segments.active.label
    : "Outside targeted segments";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Crave Kitchen — Indiranagar</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600&family=Plus+Jakarta+Sans:wght@400;600&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/static/styles.css">
</head>
<body class="flow-${esc(flow)}">
<header class="topbar">
  <div class="topbar-inner">
    <div class="brand-group">
      <a href="/" class="brand">crave<em>.</em></a>
      <span class="location">${ICON_PIN}<span>Indiranagar, Bengaluru</span></span>
    </div>
    <div class="top-actions">
      <label class="persona-wrap" title="Switch visitor segment to see how Flagsmith changes the app">
        <span class="persona-label">Viewing as</span>
        <select class="persona" id="persona" aria-label="Demo user type">
          ${Object.entries(PERSONAS).map(([id, p]) => `<option value="${id}"${id === config.personaId ? " selected" : ""}>${esc(p.label)}</option>`).join("")}
        </select>
      </label>
      <button class="btn secondary btn-md bts-btn" id="bts-toggle" type="button" aria-label="Behind the scenes" aria-expanded="false" aria-controls="bts-drawer">
        ${ICON_SLIDERS}
        <span class="bts-label-full">Behind the scenes</span>
        <span class="bts-label-short">Flags</span>
        <span class="bts-count">6</span>
      </button>
    </div>
  </div>
</header>

<main class="page-wrap">
  <section class="hero-band">
    <div class="hero-copy">
      <p class="kitchen-status"><i aria-hidden="true"></i>Kitchen open · ${esc(activeSegLabel)}${config.slot ? ` · Preview ${esc(config.slot)}` : ""}</p>
      <h1>Small-batch comfort food, cooked to order.</h1>
      <p class="hero-lead">Fresh off the pass in Indiranagar. Delivery speed, surge fees, Pro perks, and checkout flow adapt live from Flagsmith for every customer.</p>
      <div class="live-strip" aria-label="Active Flagsmith experience for this visitor">
        <div class="live-cell">
          <span class="live-k">Delivery</span>
          <strong class="live-v">${ICON_CLOCK}<span>${esc(deliverySummary)}</span></strong>
          <small>${esc(deliveryFeeText)}</small>
        </div>
        <div class="live-cell">
          <span class="live-k">Pricing</span>
          <strong class="live-v">${esc(pricingSummary)}</strong>
          <small>${esc(bts.visitor.personaLabel)}</small>
        </div>
        <div class="live-cell">
          <span class="live-k">Checkout test</span>
          <strong class="live-v">${esc(copy.modeLabel)}</strong>
          <button type="button" class="btn quiet why-link" data-open-bts>See why flags chose this</button>
        </div>
      </div>
    </div>
    <figure class="hero-photo">
      <img src="/static/images/metro-burger.jpg" alt="Metro Smash Burger fresh from the Crave kitchen" width="720" height="540">
      <figcaption>
        <span>House bestseller</span>
        <strong>Metro Smash Burger · ₹249</strong>
      </figcaption>
    </figure>
  </section>

  ${surge}

  <div class="store-layout">
    <section class="menu-col" aria-label="Menu">
      <div class="menu-head">
        <div>
          <h2>Today’s menu</h2>
          <p>8 dishes prepared fresh on order · prices in INR</p>
        </div>
        <div class="chips-wrap" id="chips-wrap">
          <div class="chips" id="chips" role="tablist" aria-label="Menu categories">
            ${categories.map((c, i) => `<button class="btn secondary btn-sm chip${i === 0 ? " on" : ""}" type="button" role="tab" aria-selected="${i === 0 ? "true" : "false"}" data-chip="${esc(c)}">${esc(c)}</button>`).join("")}
          </div>
        </div>
      </div>
      <div class="menu-grid">${cards}</div>
    </section>

    <aside class="cart-panel" id="cart-panel" aria-label="Your order bag">
      <div class="cart-rail-head">
        <div class="cart-rail-title">
          ${ICON_BAG}
          <div>
            <h2>Your bag</h2>
            <small id="cart-subtitle">Indiranagar Kitchen</small>
          </div>
        </div>
        <span class="cart-badge" id="cart-count">0</span>
      </div>

      <div class="cart-empty" id="cart-empty">
        <p>Your bag is empty.</p>
        <small>Add a dish from the menu to preview live pricing from the Java pricing service.</small>
      </div>

      <ul class="cart-lines" id="cart-lines" hidden></ul>
      <dl class="cart-summary" id="cart-summary" hidden></dl>
      <div class="cart-quote-note" id="cart-quote-note" hidden></div>

      <div class="cart-mobile-info">
        <span class="mobile-count" id="mobile-count">0</span>
        <div class="mobile-text">
          <strong id="cart-title">Your bag</strong>
          <small id="cart-total">₹0 · taxes included</small>
        </div>
      </div>

      <button class="btn primary btn-lg checkout-cta" type="button" data-testid="open-checkout" aria-label="${esc(copy.cta)}" disabled>
        <span class="cta-desktop">${esc(copy.cta)}</span>
        <span class="cta-mobile">${esc(copy.mobileCta)}</span>
      </button>
    </aside>
  </div>
</main>

${loyalty}

<div class="shade${express ? " express" : ""}" id="checkout">
  <section class="panel${express ? " express" : ""}" role="dialog" aria-modal="true" aria-label="Checkout">
    ${express ? `<div class="sheet-handle" aria-hidden="true"></div>` : ""}
    <button class="btn secondary btn-sm close" id="close-checkout" type="button" aria-label="Close checkout">×</button>
    <div id="checkout-body">
      <div class="panel-head">
        <span class="variant-tag">${esc(copy.modeLabel)}</span>
        <h2>${esc(copy.title)}</h2>
        <p class="sub">${esc(copy.sub)}</p>
      </div>
      <div class="eta-card" id="eta-card">
        <div>
          <strong>Delivery estimate</strong>
          <small id="eta-line">—</small>
        </div>
        <strong class="eta-fee" id="eta-fee">—</strong>
      </div>
      <ul class="lines" id="lines"></ul>
      <dl class="totals" id="totals"></dl>
      <div class="pay" id="pay"></div>
      <div class="error" id="quote-error" role="alert" hidden></div>
      <button class="btn primary btn-lg place" type="button" data-testid="place-order" aria-label="Place order" id="place-order">Place order</button>
    </div>
    <div class="confirmed" data-testid="order-confirmed" id="order-confirmed" hidden>
      <div class="tick" aria-hidden="true">✓</div>
      <h2>Order confirmed</h2>
      <p>Order <strong id="order-id"></strong> is in the kitchen. Arriving in <strong id="order-eta"></strong>.</p>
      <button class="btn primary btn-lg confirmed-done" id="confirmed-done" type="button">Back to menu</button>
    </div>
  </section>
</div>

${renderBehindTheScenesDrawer(bts)}

<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script id="crave-config" type="application/json">${json({ menu: MENU, flow, copy, client: clientConfig })}</script>
<script src="/vendor/flagsmith.js"></script>
<script src="/static/app.js"></script>
</body>
</html>`;
}
