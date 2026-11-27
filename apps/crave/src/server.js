import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 3000);
const flagsmithUrl = (process.env.FLAGSMITH_API_URL ?? "http://localhost:4001/api/v1").replace(/\/+$/, "");
const environmentKey = process.env.FLAGSMITH_ENVIRONMENT_KEY ?? "demo-environment-key";
const shimUrl = (process.env.FLAGMATRIX_SHIM_URL ?? "http://localhost:4001").replace(/\/+$/, "");

const menu = [
  { id: "metro-burger", name: "Metro Smash Burger", description: "Double smash patty, aged cheddar, house pickles, metro sauce.", price: 249, category: "Bestseller", emoji: "🍔" },
  { id: "truffle-fries", name: "Truffle Parmesan Fries", description: "Crispy shoestring fries, parmesan snow, truffle aioli.", price: 149, category: "Sides", emoji: "🍟" },
  { id: "mango-fizz", name: "Alphonso Mango Fizz", description: "Real Alphonso, lime, a little sparkle.", price: 99, category: "Drinks", emoji: "🥭" },
];

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  if (req.method === "GET" && url.pathname === "/health") {
    return send(res, 200, "ok", "text/plain");
  }
  if (req.method === "GET" && url.pathname === "/") {
    const config = await getPageConfig(req);
    return send(res, 200, renderPage(config), "text/html; charset=utf-8");
  }
  if (req.method === "POST" && url.pathname === "/api/order") {
    const orderId = Math.random().toString(36).slice(2, 8).toUpperCase();
    return send(res, 201, { ok: true, orderId, message: "Your Crave order is confirmed." }, "application/json");
  }
  return send(res, 404, "Not found", "text/plain");
});

server.listen(port, "0.0.0.0", () => console.log(`Crave listening on ${port}`));

async function getPageConfig(req) {
  const slot = readCookie(req.headers.cookie, "fm_slot");
  const fallback = {
    slot,
    checkoutFlow: "classic",
    etaMins: 38,
    fee: 0,
    etaLabel: "Standard",
    loyaltyUpsell: false,
    surgeBanner: false,
    source: "demo fallback",
    eventUrl: `${(process.env.FLAGSMITH_BROWSER_API_URL ?? "http://localhost:8000/api/v1").replace(/\/+$/, "")}/events/`,
  };
  if (!slot) return fallback;
  try {
    const planResponse = await fetch(`${shimUrl}/__flagmatrix/plan`, { signal: AbortSignal.timeout(600) });
    if (!planResponse.ok) return fallback;
    const planPayload = await planResponse.json();
    const current = planPayload.slots?.find((candidate) => candidate.id === slot);
    if (!current) return fallback;
    const checkoutFlow = String(current.flagOverrides?.checkout_flow?.value ?? "classic");
    let deliveryConfig;
    try {
      deliveryConfig = JSON.parse(String(current.flagOverrides?.delivery_eta_mode?.value ?? "null"));
    } catch {
      deliveryConfig = undefined;
    }
    const freeMetro = current.traits?.plan === "free" && current.traits?.city_tier === "metro";
    const vip = current.traits?.beta_opt_in === true;
    const demoConfig = {
      ...fallback,
      slot,
      checkoutFlow,
      etaMins: Number(deliveryConfig?.etaMins ?? (current.traits?.plan === "pro" ? 26 : 38)),
      fee: Number(deliveryConfig?.fee ?? (current.traits?.plan === "pro" ? 0 : freeMetro ? 29 : 0)),
      etaLabel: String(deliveryConfig?.label ?? (current.traits?.plan === "pro" ? "Priority" : freeMetro ? "Metro Express" : "Standard")),
      loyaltyUpsell: freeMetro && !vip,
      surgeBanner: freeMetro && !vip,
    };
    const identityResponse = await fetch(`${flagsmithUrl}/identities/`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-environment-key": environmentKey },
      body: JSON.stringify({ identifier: `fm:${slot}:crave-preview`, transient: true, traits: [] }),
      signal: AbortSignal.timeout(1500),
    });
    if (!identityResponse.ok) return demoConfig;
    const identity = await identityResponse.json();
    const flags = Array.isArray(identity.flags) ? identity.flags : [];
    const findFlag = (name) => flags.find((flag) => flag.feature?.name === name || flag.feature_name === name);
    const checkout = findFlag("checkout_flow");
    const delivery = findFlag("delivery_eta_mode");
    const loyalty = findFlag("loyalty_upsell_bar");
    const surge = findFlag("surge_fee_banner");
    let remoteConfig;
    try {
      remoteConfig = typeof delivery?.value === "string" ? JSON.parse(delivery.value) : delivery?.value;
    } catch {
      remoteConfig = undefined;
    }
    return {
      ...demoConfig,
      checkoutFlow: String(checkout?.value ?? demoConfig.checkoutFlow),
      etaMins: Number(remoteConfig?.etaMins ?? demoConfig.etaMins),
      fee: Number(remoteConfig?.fee ?? demoConfig.fee),
      etaLabel: String(remoteConfig?.label ?? demoConfig.etaLabel),
      loyaltyUpsell: typeof loyalty?.enabled === "boolean" ? loyalty.enabled : demoConfig.loyaltyUpsell,
      surgeBanner: typeof surge?.enabled === "boolean" ? surge.enabled : demoConfig.surgeBanner,
      source: "Flagsmith preview",
    };
  } catch {
    return fallback;
  }
}

function renderPage(config) {
  const itemCards = menu.map((item, index) => `
    <article class="menu-card">
      <div class="food-art art-${index}"><span>${item.emoji}</span><small>${escapeHtml(item.category)}</small></div>
      <div class="food-copy"><h3>${escapeHtml(item.name)}</h3><p>${escapeHtml(item.description)}</p><div class="food-bottom"><strong>₹${item.price}</strong><button class="add-btn" data-testid="add-to-cart-${index}" data-index="${index}" aria-label="Add ${escapeHtml(item.name)}">+</button></div></div>
    </article>`).join("");
  const express = config.checkoutFlow === "express_sheet";
  const split = config.checkoutFlow === "split_pay";
  const checkoutLabel = express ? "Express checkout" : split ? "Split Pay" : "Checkout";
  const banner = config.surgeBanner ? `<div class="surge-banner"><span>⚡</span><div><b>Metro is buzzing</b><small>₹29 express delivery · ${config.etaMins} min</small></div><i>LIVE</i></div>` : "";
  const loyalty = config.loyaltyUpsell ? `<aside class="loyalty-bar" data-testid="loyalty-upsell"><span class="spark">✳</span><div><b>You’re ₹${Math.max(1, 299 - 249)} from free delivery</b><small>Add one more favourite and save ₹${config.fee}</small></div><button aria-label="See rewards">↗</button></aside>` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Crave — good food, on your way</title>
<style>
:root{font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#25251f;background:#f8f8f5;font-synthesis:none}*{box-sizing:border-box}body{margin:0}.topbar{height:68px;border-bottom:1px solid #e8e8e1;background:#fff;display:flex;align-items:center;justify-content:space-between;padding:0 max(calc((100vw - 1200px)/2),24px);position:sticky;top:0;z-index:4}.brand{font-size:23px;font-weight:900;letter-spacing:-1.3px}.brand em{font-style:normal;color:#e85638}.brand small{font-size:9px;color:#8f9189;display:block;letter-spacing:1.6px;margin-top:-3px}.top-actions{display:flex;gap:12px;align-items:center}.location{font-size:12px;color:#66685f}.avatar{background:#f1eee4;border:0;border-radius:50%;width:36px;height:36px;font-weight:800}.hero{max-width:1200px;margin:0 auto;padding:36px 24px 24px;display:grid;grid-template-columns:1.3fr .7fr;gap:30px;align-items:center}.eyebrow{font-size:11px;letter-spacing:1.7px;font-weight:800;color:#de5639;text-transform:uppercase}.hero h1{font-size:clamp(34px,5vw,58px);letter-spacing:-2.7px;line-height:1.02;margin:12px 0}.hero p{color:#77796f;max-width:460px;line-height:1.6;font-size:14px}.hero-art{height:160px;border-radius:22px;background:linear-gradient(130deg,#ffdfb1,#f29a70 55%,#a4b867);position:relative;overflow:hidden;display:grid;place-items:center}.hero-art:before,.hero-art:after{content:"";position:absolute;border-radius:50%;width:190px;height:190px;background:#ffe8b8;opacity:.5;right:-20px;top:-85px}.hero-art:after{width:125px;height:125px;right:80px;top:80px;background:#587a3b;opacity:.75}.hero-art span{position:relative;z-index:2;font-size:90px;filter:drop-shadow(0 15px 9px #54382340)}.meta-strip{max-width:1200px;margin:0 auto 20px;padding:0 24px;display:flex;gap:10px;flex-wrap:wrap}.meta-pill{border-radius:999px;background:#fff;border:1px solid #ecece5;padding:9px 13px;font-size:11px;color:#66685f}.meta-pill b{color:#25251f}.meta-pill.source{margin-left:auto;color:#7a7c73}.surge-banner{max-width:1152px;margin:0 auto 24px;padding:13px 16px;border:1px solid #f4d0a6;border-radius:14px;background:#fff8ee;display:flex;align-items:center;gap:12px;color:#ab5424}.surge-banner>span{font-size:20px}.surge-banner small{display:block;color:#9e7b5c;margin-top:3px}.surge-banner i{margin-left:auto;font-style:normal;font-size:9px;letter-spacing:1px;background:#fce8d1;padding:5px 8px;border-radius:999px}.section{max-width:1200px;margin:auto;padding:0 24px 150px}.section-head{display:flex;justify-content:space-between;align-items:end;margin:25px 0 16px}.section-head h2{margin:0;font-size:24px;letter-spacing:-.7px}.section-head p{margin:5px 0 0;color:#8a8c83;font-size:12px}.menu-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.menu-card{border:1px solid #e9e9e2;border-radius:18px;background:#fff;overflow:hidden}.food-art{height:150px;display:grid;place-items:center;position:relative;background:linear-gradient(135deg,#fff1ce,#f3bd82)}.food-art span{font-size:68px;filter:drop-shadow(0 10px 8px #57331b30)}.food-art small{position:absolute;top:12px;left:12px;background:#ffffffc9;border-radius:999px;padding:6px 9px;font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:.8px}.art-1{background:linear-gradient(135deg,#efd7a7,#b4c07c)}.art-2{background:linear-gradient(135deg,#fae5ac,#edaa74)}.food-copy{padding:15px}.food-copy h3{margin:0;font-size:15px}.food-copy p{font-size:11px;color:#85877e;line-height:1.5;min-height:32px;margin:7px 0 13px}.food-bottom{display:flex;align-items:center;justify-content:space-between}.food-bottom strong{font-size:14px}.add-btn{background:#272920;color:#fff;border:0;border-radius:10px;width:34px;height:34px;font-size:23px;cursor:pointer}.cart-bar{position:fixed;z-index:6;bottom:18px;left:50%;transform:translateX(-50%);width:min(650px,calc(100% - 32px));background:#25271f;color:#fff;border-radius:16px;padding:12px 14px;display:none;align-items:center;gap:12px;box-shadow:0 12px 40px #1a1b1840}.cart-bar.visible{display:flex}.cart-count{background:#e95a3c;border-radius:8px;padding:7px 10px;font-weight:800}.cart-info{flex:1}.cart-info b{font-size:12px}.cart-info small{display:block;color:#c1c2b9;font-size:10px;margin-top:3px}.checkout-btn,.place-btn{border:0;border-radius:10px;background:#f16a48;color:#fff;padding:12px 16px;font-weight:800;cursor:pointer}.loyalty-bar{position:fixed;z-index:10;bottom:0;left:0;right:0;height:74px;background:#fffdf6;border-top:1px solid #ead9b5;box-shadow:0 -8px 26px #47371d22;display:flex;align-items:center;padding:0 max(calc((100vw - 1140px)/2),24px);gap:12px}.spark{background:#f9edce;color:#b78427;border-radius:11px;padding:11px;font-size:17px}.loyalty-bar div{flex:1}.loyalty-bar b{font-size:12px}.loyalty-bar small{display:block;color:#88816e;font-size:10px;margin-top:4px}.loyalty-bar button{border:0;background:#f6edda;border-radius:50%;width:34px;height:34px}.checkout-shade{position:fixed;z-index:7;inset:0;background:#17181366;display:none;align-items:flex-end;justify-content:center}.checkout-shade.open{display:flex}.checkout-panel{width:min(590px,100%);background:#fff;border-radius:22px 22px 0 0;padding:24px 24px 26px;position:relative;box-shadow:0 -6px 30px #0002}.checkout-panel h2{margin:2px 0 5px;letter-spacing:-.8px}.checkout-panel p{color:#82847b;font-size:12px;margin:0 0 20px}.checkout-close{position:absolute;right:20px;top:20px;border:0;border-radius:50%;width:34px;height:34px;background:#f1f1ec;font-size:18px}.eta-card{display:flex;justify-content:space-between;align-items:center;padding:14px;border:1px solid #ecece4;border-radius:12px;margin-bottom:12px}.eta-card small{display:block;color:#8a8c83;font-size:10px;margin-top:4px}.pay-option{border:1px solid #ecece4;border-radius:11px;padding:12px;margin:8px 0;font-size:12px}.place-btn{width:100%;margin-top:12px;padding:15px;font-size:13px;position:relative;z-index:1}.checkout-panel.express{padding-bottom:30px}.order-confirmed{display:none;margin-top:12px;border-radius:12px;padding:12px;background:#e8f4e8;color:#27703f;font-weight:800;font-size:13px;text-align:center}.order-confirmed.show{display:block}.toast{position:fixed;z-index:12;top:80px;left:50%;transform:translateX(-50%);background:#272920;color:white;border-radius:10px;padding:10px 14px;font-size:12px;display:none}.toast.show{display:block}@media(max-width:760px){.hero{grid-template-columns:1fr;padding-top:25px}.hero-art{height:120px}.menu-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.food-art{height:118px}.food-art span{font-size:54px}.food-copy{padding:11px}.food-copy h3{font-size:12px}.food-copy p{font-size:10px;min-height:44px}.location{display:none}.meta-strip{gap:7px}.meta-pill{font-size:10px;padding:7px 9px}.meta-pill.source{margin-left:0}.section{padding-left:16px;padding-right:16px}.hero{padding-left:16px;padding-right:16px}.surge-banner{margin-left:16px;margin-right:16px}.section-head h2{font-size:20px}.loyalty-bar{height:70px;padding:0 15px}.cart-bar{bottom:12px}.loyalty-bar~.cart-bar{bottom:12px}.checkout-panel{padding:22px 18px 24px}.checkout-panel.express .place-btn{margin-bottom:20px}}
body:has(.loyalty-bar) .cart-bar.visible{bottom:82px}.checkout-shade:not(.express){align-items:center}@media(max-width:760px){body:has(.loyalty-bar) .cart-bar.visible{bottom:78px}}
</style></head>
<body>
<header class="topbar"><div class="brand">crave<em>.</em><small>GOOD FOOD, ON YOUR WAY</small></div><div class="top-actions"><span class="location">⌖ &nbsp; Indiranagar, Bengaluru</span><button class="avatar" aria-label="Account">M</button></div></header>
<main><section class="hero"><div><div class="eyebrow">Good things are cooking</div><h1>Your next<br>great bite.</h1><p>Small-batch favourites, made fresh and delivered fast. Pick your mood; we’ll handle the rest.</p></div><div class="hero-art" aria-label="Freshly made burger"><span>🍔</span></div></section>
<div class="meta-strip"><div class="meta-pill">⌁ &nbsp;<b>${config.etaMins} min</b> · ${escapeHtml(config.etaLabel)}</div><div class="meta-pill">Delivery &nbsp;<b>${config.fee ? `₹${config.fee}` : "Free"}</b></div><div class="meta-pill">✦ &nbsp;4.9 rating</div><div class="meta-pill source">Preview: ${escapeHtml(config.slot ?? "default")} · ${escapeHtml(config.source)}</div></div>
${banner}<section class="section"><div class="section-head"><div><h2>Today’s cravings</h2><p>Fresh picks from the Crave kitchen</p></div><span class="meta-pill">⌄ &nbsp;Bengaluru</span></div><div class="menu-grid">${itemCards}</div></section></main>
<aside class="cart-bar" id="cart-bar"><span class="cart-count" id="cart-count">0</span><div class="cart-info"><b id="cart-title">Your cart</b><small id="cart-total">₹0 · Taxes included</small></div><button class="checkout-btn" data-testid="open-checkout">${escapeHtml(checkoutLabel)} &nbsp;→</button></aside>
${loyalty}<div class="checkout-shade ${express ? "express" : ""}" id="checkout"><section class="checkout-panel ${express ? "express" : ""}" role="dialog" aria-modal="true" aria-label="Checkout"><button class="checkout-close" id="close-checkout" aria-label="Close">×</button><div class="eyebrow">${express ? "One quick step" : "Almost there"}</div><h2>${express ? "Express checkout" : split ? "Split the good stuff" : "Review your order"}</h2><p>Fresh from the Crave kitchen, on its way to you.</p><div class="eta-card"><div><b>Delivery</b><small>${config.etaMins} min · ${escapeHtml(config.etaLabel)}</small></div><b>${config.fee ? `₹${config.fee}` : "FREE"}</b></div>${split ? `<div class="pay-option">◉ &nbsp;Pay ₹${Math.ceil((249 + config.fee) / 2)} now, the rest later</div>` : `<div class="pay-option">◉ &nbsp;Pay on delivery</div><div class="pay-option">○ &nbsp;UPI · Cards · Wallets</div>`}<button class="place-btn" data-testid="place-order">Place Order &nbsp;·&nbsp; ₹<span id="order-total">${249 + config.fee}</span></button><div class="order-confirmed" data-testid="order-confirmed" id="order-confirmed">✓ &nbsp;Order confirmed · <span id="order-id"></span></div></section></div>
<div class="toast" id="toast"></div>
<script>
const cart=[];const bar=document.getElementById("cart-bar");const count=document.getElementById("cart-count");const title=document.getElementById("cart-title");const total=document.getElementById("cart-total");const orderTotal=document.getElementById("order-total");const toast=document.getElementById("toast");const checkout=document.getElementById("checkout");
document.querySelectorAll(".add-btn").forEach(button=>button.addEventListener("click",()=>{const item=${JSON.stringify(menu)}[Number(button.dataset.index)];cart.push(item);count.textContent=String(cart.length);title.textContent=cart.length===1?item.name:cart.length+" delicious picks";const sum=cart.reduce((n,x)=>n+x.price,0);total.textContent="₹"+sum+" · Taxes included";orderTotal.textContent=String(sum+${config.fee});bar.classList.add("visible");toast.textContent=item.name+" added to your cart";toast.classList.add("show");setTimeout(()=>toast.classList.remove("show"),1300)}));
document.querySelector('[data-testid="open-checkout"]').addEventListener("click",()=>checkout.classList.add("open"));document.getElementById("close-checkout").addEventListener("click",()=>checkout.classList.remove("open"));
document.querySelector('[data-testid="place-order"]').addEventListener("click",async()=>{if(!cart.length)return;try{const response=await fetch("/api/order",{method:"POST"});if(!response.ok)throw new Error("Order could not be placed");const order=await response.json();document.getElementById("order-id").textContent=order.orderId;document.getElementById("order-confirmed").classList.add("show");if(${Boolean(config.slot)}){const eventResponse=await fetch(${JSON.stringify(config.eventUrl)},{method:"POST",headers:{"content-type":"application/json","x-environment-key":${JSON.stringify(environmentKey)}},body:JSON.stringify({events:[{event_name:"order_placed",identifier:${JSON.stringify(config.slot ? `fm:${config.slot}:crave-preview` : "crave-demo")}}]})});if(!eventResponse.ok)toast.textContent="Order placed; preview metric could not be quarantined";}}catch{toast.textContent="Could not place order — please try again";toast.classList.add("show")}});
</script></body></html>`;
}

function readCookie(header = "", name) {
  const entry = header.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : null;
}

function send(res, status, body, contentType) {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}
