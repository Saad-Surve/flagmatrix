(() => {
  const { menu, flow, client } = JSON.parse(document.getElementById("crave-config").textContent);
  const $ = (id) => document.getElementById(id);
  const rupees = (n) => `₹${n}`;
  const cart = new Map(); // index -> qty
  let quotePromise = Promise.resolve(null);
  let quoteState = { status: "idle" }; // idle | pricing | ok | error

  // ---- Flagsmith browser SDK: records the checkout_flow exposure and the order_placed metric.
  // Inside a FlagMatrix tile these requests are rerouted to the Safe Shim and quarantined.
  const flagsmithReady = (async () => {
    const fs = window.flagsmith;
    if (!fs || !client.environmentID) return null;
    try {
      await fs.init({
        environmentID: client.environmentID, api: client.api, identity: client.identity, traits: client.traits,
        cacheFlags: false, enableAnalytics: false, enableEvents: true,
        eventProcessorConfig: { eventsApiUrl: client.eventsApiUrl, flushInterval: 2000 },
      });
      fs.getExperimentFlag("checkout_flow");
      return fs;
    } catch (error) { console.warn("Flagsmith unavailable", error); return null; }
  })();

  // ---- cart
  const lines = () => [...cart].filter(([, q]) => q > 0).map(([i, qty]) => ({ id: menu[i].id, name: menu[i].name, price: menu[i].price, qty }));
  const count = () => lines().reduce((n, l) => n + l.qty, 0);
  const subtotal = () => lines().reduce((n, l) => n + l.price * l.qty, 0);

  function toast(message) {
    const t = $("toast"); t.textContent = message; t.classList.add("show");
    clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove("show"), 1400);
  }

  function renderCart() {
    menu.forEach((_, i) => {
      const q = cart.get(i) ?? 0;
      document.querySelector(`[data-qty="${i}"]`).hidden = q === 0;
      document.querySelector(`[data-minus="${i}"]`).hidden = q === 0;
      document.querySelector(`[data-qty="${i}"]`).textContent = q;
    });
    const n = count();
    $("cart-count").textContent = n;
    $("cart-title").textContent = n === 1 ? lines()[0].name : `${n} delicious picks`;
    $("cart-total").textContent = `${rupees(subtotal())} · taxes included`;
    $("cart-bar").classList.toggle("visible", n > 0);
  }

  // ---- pricing (crave-web -> crave-pricing). Prefetched on every cart change so that the
  // checkout opens with a ready price instead of a spinner.
  function refreshQuote() {
    const body = JSON.stringify({ cart: lines() });
    quoteState = { status: "pricing" };
    quotePromise = fetch("/api/quote", { method: "POST", headers: { "content-type": "application/json" }, body })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        quoteState = r.ok ? { status: "ok", quote: data } : { status: "error", message: data.message ?? "Pricing is unavailable right now" };
      })
      .catch(() => { quoteState = { status: "error", message: "Pricing is unavailable right now" }; })
      .then(() => { if ($("checkout").classList.contains("open")) renderCheckout(); return quoteState; });
    return quotePromise;
  }

  const FLOW_NAME = { classic: "Checkout", express_sheet: "Express checkout", split_pay: "Split Pay" };

  function renderCheckout() {
    const place = $("place-order");
    $("lines").innerHTML = lines().map((l) => `<li><span>${l.qty} × ${l.name}</span><b>${rupees(l.price * l.qty)}</b></li>`).join("");
    const err = $("quote-error");
    $("eta-card").hidden = quoteState.status === "error";
    if (quoteState.status === "ok") {
      const q = quoteState.quote;
      $("eta-line").textContent = `${q.etaMins} min · ${q.etaLabel}`;
      $("eta-fee").textContent = q.deliveryFee ? rupees(q.deliveryFee) : "FREE";
      const rows = [["Items", rupees(q.subtotal)]];
      if (q.discount) rows.push(["Crave Pro discount", `−${rupees(q.discount)}`]);
      rows.push(["Delivery", q.deliveryFee ? rupees(q.deliveryFee) : "Free"]);
      if (q.surge) rows.push(["Surge fee", rupees(q.surge)]);
      rows.push(["Total", rupees(q.total)]);
      $("totals").innerHTML = rows.map(([k, v], i) => `<div class="${i === rows.length - 1 ? "grand" : ""}"><dt>${k}</dt><dd>${v}</dd></div>`).join("");
      $("pay").innerHTML = q.paymentOptions.map((o, i) =>
        `<label class="pay-option${i === 0 ? " on" : ""}"><span class="radio"></span><span><b>${o.label}</b><small>${o.detail}</small></span></label>`).join("");
      err.hidden = true;
      place.disabled = false; place.dataset.state = "ready";
      place.innerHTML = `Place order &nbsp;·&nbsp; ${rupees(q.payNow ?? q.total)}${q.paymentOptions[0].payNow ? " today" : ""}`;
    } else if (quoteState.status === "error") {
      $("totals").innerHTML = ""; $("pay").innerHTML = "";
      err.hidden = false;
      err.innerHTML = `<b>Couldn't price ${FLOW_NAME[flow]}</b><span>${quoteState.message}. Try another payment method or come back in a moment.</span>`;
      place.disabled = true; place.dataset.state = "unavailable";
      place.textContent = "Place order";
    } else {
      // Pricing still in flight: the button stays usable; a click waits for the price.
      place.disabled = false; place.dataset.state = "pricing"; place.textContent = "Place order";
    }
  }

  function openCheckout() {
    $("checkout").classList.add("open");
    $("checkout-body").hidden = false; $("order-confirmed").hidden = true;
    renderCheckout();
  }

  async function placeOrder() {
    const place = $("place-order");
    if (place.disabled || !count()) return;
    place.disabled = true;
    await quotePromise;
    if (quoteState.status !== "ok") { renderCheckout(); return; }
    try {
      const response = await fetch("/api/order", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cart: lines() }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Order could not be placed");
      const fs = await flagsmithReady;
      if (fs) {
        fs.trackEvent("order_placed", { value: data.total });
        await Promise.race([Promise.resolve(fs.flushEvents && fs.flushEvents()).catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
      }
      $("order-id").textContent = data.orderId;
      $("order-eta").textContent = `${data.etaMins} min`;
      $("checkout-body").hidden = true; $("order-confirmed").hidden = false;
    } catch (error) {
      place.disabled = false;
      toast("Couldn't place your order — please try again");
    }
  }

  // ---- wiring
  document.querySelectorAll("[data-plus]").forEach((b) => b.addEventListener("click", () => {
    const i = Number(b.dataset.plus); cart.set(i, (cart.get(i) ?? 0) + 1);
    renderCart(); refreshQuote(); toast(`${menu[i].name} added to your cart`);
  }));
  document.querySelectorAll("[data-minus]").forEach((b) => b.addEventListener("click", () => {
    const i = Number(b.dataset.minus); cart.set(i, Math.max(0, (cart.get(i) ?? 0) - 1));
    renderCart(); refreshQuote();
  }));
  document.querySelector('[data-testid="open-checkout"]').addEventListener("click", openCheckout);
  $("close-checkout").addEventListener("click", () => $("checkout").classList.remove("open"));
  $("place-order").addEventListener("click", placeOrder);
  document.querySelectorAll("[data-chip]").forEach((chip) => chip.addEventListener("click", () => {
    document.querySelectorAll("[data-chip]").forEach((c) => c.classList.toggle("on", c === chip));
    document.querySelectorAll(".card").forEach((card) => { card.hidden = chip.dataset.chip !== "All" && card.dataset.category !== chip.dataset.chip; });
  }));
  $("persona").addEventListener("change", (e) => { location.href = `/?persona=${encodeURIComponent(e.target.value)}`; });
  renderCart();
})();
