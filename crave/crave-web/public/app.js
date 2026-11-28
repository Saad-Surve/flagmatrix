(() => {
  const { menu, flow, copy, client } = JSON.parse(document.getElementById("crave-config").textContent);
  const $ = (id) => document.getElementById(id);
  const rupees = (n) => `₹${n}`;
  const cart = new Map(); // index -> qty
  let quotePromise = Promise.resolve(null);
  let quoteState = { status: "idle" }; // idle | pricing | ok | error
  let selectedPayIndex = 0;
  let checkoutOpener = null;
  let btsOpener = null;
  let monoLoaded = false;

  // ---- Flagsmith browser SDK: records the checkout_flow exposure and the order_placed metric.
  // Inside a FlagMatrix tile these requests are rerouted to the Safe Shim and quarantined.
  const flagsmithReady = (async () => {
    const fs = window.flagsmith;
    if (!fs || !client.environmentID) return null;
    try {
      await fs.init({
        environmentID: client.environmentID,
        api: client.api,
        identity: client.identity,
        traits: client.traits,
        cacheFlags: false,
        enableAnalytics: false,
        enableEvents: true,
        eventProcessorConfig: { eventsApiUrl: client.eventsApiUrl, flushInterval: 2000 },
      });
      fs.getExperimentFlag("checkout_flow");
      return fs;
    } catch (error) {
      console.warn("Flagsmith unavailable", error);
      return null;
    }
  })();

  // ---- Cart helpers
  const lines = () =>
    [...cart]
      .filter(([, q]) => q > 0)
      .map(([i, qty]) => ({ index: i, id: menu[i].id, name: menu[i].name, price: menu[i].price, qty }));
  const count = () => lines().reduce((n, l) => n + l.qty, 0);
  const subtotal = () => lines().reduce((n, l) => n + l.price * l.qty, 0);

  function toast(message) {
    const t = $("toast");
    t.textContent = message;
    t.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove("show"), 1800);
  }

  function renderCart() {
    menu.forEach((_, i) => {
      const q = cart.get(i) ?? 0;
      const qtyEl = document.querySelector(`[data-qty="${i}"]`);
      const minusEl = document.querySelector(`[data-minus="${i}"]`);
      const plusWord = document.querySelector(`[data-plus="${i}"] .plus-word`);
      if (qtyEl) {
        qtyEl.hidden = q === 0;
        qtyEl.textContent = q;
      }
      if (minusEl) minusEl.hidden = q === 0;
      if (plusWord) plusWord.hidden = q > 0;
    });

    const items = lines();
    const n = count();
    const sub = subtotal();
    const panel = $("cart-panel");
    const openBtn = document.querySelector('[data-testid="open-checkout"]');

    panel.classList.toggle("has-items", n > 0);
    $("cart-count").textContent = n;
    $("mobile-count").textContent = n;
    $("cart-empty").hidden = n > 0;
    $("cart-lines").hidden = n === 0;
    $("cart-summary").hidden = n === 0;
    openBtn.disabled = n === 0;

    if (n === 0) {
      $("cart-title").textContent = "Your bag";
      $("cart-total").textContent = "₹0 · taxes included";
      $("cart-quote-note").hidden = true;
      return;
    }

    $("cart-lines").innerHTML = items
      .map(
        (l) => `
      <li>
        <span class="cl-qty">${l.qty}×</span>
        <span class="cl-name">${l.name}</span>
        <span class="cl-price">${rupees(l.price * l.qty)}</span>
      </li>`,
      )
      .join("");

    if (quoteState.status === "ok") {
      const q = quoteState.quote;
      const rows = [["Subtotal", rupees(q.subtotal)]];
      if (q.discount) rows.push(["Pro discount", `−${rupees(q.discount)}`, "perk"]);
      rows.push(["Delivery", q.deliveryFee ? rupees(q.deliveryFee) : "Free", q.deliveryFee ? "" : "perk"]);
      if (q.surge) rows.push(["Surge fee", rupees(q.surge)]);
      rows.push(["Total", rupees(q.total), "total"]);
      $("cart-summary").innerHTML = rows
        .map(([k, v, cls = ""]) => `<div class="${cls}"><dt>${k}</dt><dd>${v}</dd></div>`)
        .join("");
      $("cart-quote-note").hidden = true;
      $("cart-total").textContent = `${rupees(q.total)} · ${q.etaMins} min`;
    } else if (quoteState.status === "error") {
      $("cart-summary").innerHTML = `<div><dt>Subtotal</dt><dd>${rupees(sub)}</dd></div>`;
      $("cart-quote-note").hidden = false;
      $("cart-quote-note").textContent = quoteState.message;
      $("cart-total").textContent = `${rupees(sub)} · see checkout`;
    } else {
      $("cart-summary").innerHTML = `<div><dt>Subtotal</dt><dd>${rupees(sub)}</dd></div><div class="muted"><dt>Pricing</dt><dd>Calculating…</dd></div>`;
      $("cart-quote-note").hidden = true;
      $("cart-total").textContent = `${rupees(sub)} · updating`;
    }

    $("cart-title").textContent = n === 1 ? items[0].name : `${n} dishes selected`;
  }

  // ---- Pricing (crave-web -> crave-pricing). Prefetched on every cart change so checkout
  // opens with a ready price instead of a spinner.
  function refreshQuote() {
    const current = lines().map(({ id, name, price, qty }) => ({ id, name, price, qty }));
    if (current.length === 0) {
      quoteState = { status: "idle" };
      quotePromise = Promise.resolve(null);
      renderCart();
      return quotePromise;
    }
    const body = JSON.stringify({ cart: current });
    quoteState = { status: "pricing" };
    renderCart();
    quotePromise = fetch("/api/quote", { method: "POST", headers: { "content-type": "application/json" }, body })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        quoteState = r.ok
          ? { status: "ok", quote: data }
          : { status: "error", message: data.message ?? "Pricing is unavailable right now" };
      })
      .catch(() => {
        quoteState = { status: "error", message: "Pricing is unavailable right now" };
      })
      .then(() => {
        renderCart();
        if ($("checkout").classList.contains("open")) renderCheckout();
        return quoteState;
      });
    return quotePromise;
  }

  const FLOW_NAME = { classic: "Checkout", express_sheet: "Express checkout", split_pay: "Split Pay" };

  function renderPaymentOptions(q) {
    if (flow === "split_pay" && q.paymentOptions?.[0]?.installments) {
      const opt = q.paymentOptions[0];
      const n = opt.installments;
      const payNow = opt.payNow ?? q.total;
      const restEach = Math.floor((q.total - payNow) / Math.max(1, n - 1));
      const steps = Array.from({ length: n }, (_, idx) => {
        const label = idx === 0 ? "Today" : `Week ${idx + 1}`;
        const amt = idx === 0 ? payNow : restEach;
        return `<div class="split-step${idx === 0 ? " now" : ""}"><span>${label}</span><strong>${rupees(amt)}</strong></div>`;
      }).join("");
      return `
        <div class="split-schedule">
          <div class="split-head"><strong>${opt.label}</strong><span>${opt.detail}</span></div>
          <div class="split-steps">${steps}</div>
        </div>`;
    }
    if (flow === "express_sheet") {
      return `
        <div class="express-pay-pill">
          <span class="radio"></span>
          <div><strong>Instant UPI &amp; cards</strong><small>One-tap pay · switchable after order</small></div>
        </div>`;
    }
    return q.paymentOptions
      .map(
        (o, i) => `
      <label class="pay-option${i === selectedPayIndex ? " on" : ""}" data-pay-index="${i}">
        <span class="radio"></span>
        <span><b>${o.label}</b><small>${o.detail}</small></span>
      </label>`,
      )
      .join("");
  }

  function renderCheckout() {
    const place = $("place-order");
    const items = lines();
    $("lines").innerHTML = items.map((l) => `<li><span>${l.qty} × ${l.name}</span><b>${rupees(l.price * l.qty)}</b></li>`).join("");
    const err = $("quote-error");
    $("eta-card").hidden = quoteState.status === "error";

    if (quoteState.status === "ok") {
      const q = quoteState.quote;
      $("eta-line").textContent = `${q.etaMins} min · ${q.etaLabel}`;
      $("eta-fee").textContent = q.deliveryFee ? rupees(q.deliveryFee) : "Free";
      const rows = [["Items", rupees(q.subtotal)]];
      if (q.discount) rows.push(["Crave Pro discount", `−${rupees(q.discount)}`]);
      rows.push(["Delivery", q.deliveryFee ? rupees(q.deliveryFee) : "Free"]);
      if (q.surge) rows.push(["Surge fee", rupees(q.surge)]);
      rows.push(["Total", rupees(q.total)]);
      $("totals").innerHTML = rows
        .map(([k, v], i) => `<div class="${i === rows.length - 1 ? "grand" : ""}"><dt>${k}</dt><dd>${v}</dd></div>`)
        .join("");
      $("pay").innerHTML = renderPaymentOptions(q);
      $("pay").querySelectorAll("[data-pay-index]").forEach((el) =>
        el.addEventListener("click", () => {
          selectedPayIndex = Number(el.dataset.payIndex);
          renderCheckout();
        }),
      );
      err.hidden = true;
      place.disabled = false;
      place.dataset.state = "ready";
      const payNow = q.paymentOptions?.[0]?.payNow;
      place.textContent = `Place order · ${rupees(payNow ?? q.total)}${payNow ? " today" : ""}`;
    } else if (quoteState.status === "error") {
      $("totals").innerHTML = "";
      $("pay").innerHTML = "";
      err.hidden = false;
      err.innerHTML = `<b>Couldn't price ${FLOW_NAME[flow]}</b><span>${quoteState.message}. Try adding another item or switching payment flow.</span>`;
      place.disabled = true;
      place.dataset.state = "unavailable";
      place.textContent = "Place order";
    } else {
      $("totals").innerHTML = `<div class="grand"><dt>Calculating total…</dt><dd>${rupees(subtotal())}</dd></div>`;
      $("pay").innerHTML = "";
      err.hidden = true;
      place.disabled = false;
      place.dataset.state = "pricing";
      place.textContent = "Place order";
    }
  }

  function ensureMonoFont() {
    if (monoLoaded) return;
    monoLoaded = true;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600&display=swap";
    document.head.appendChild(link);
  }

  function focusablesIn(container) {
    if (!container) return [];
    const selector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return [...container.querySelectorAll(selector)].filter((el) => {
      if (el.closest("[hidden]")) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    });
  }

  function trapTab(e, container) {
    const items = focusablesIn(container);
    if (!items.length) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || !container.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !container.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    }
  }

  function closeBts() {
    if ($("bts-drawer").hidden) return;
    $("bts-drawer").hidden = true;
    $("bts-backdrop").hidden = true;
    $("bts-toggle").setAttribute("aria-expanded", "false");
    const opener = btsOpener;
    btsOpener = null;
    if (opener && opener.isConnected) opener.focus();
  }

  function openBts() {
    ensureMonoFont();
    if ($("bts-drawer").hidden) btsOpener = document.activeElement;
    $("bts-drawer").hidden = false;
    $("bts-backdrop").hidden = false;
    $("bts-toggle").setAttribute("aria-expanded", "true");
    $("bts-close").focus();
  }

  function setPageInert(on) {
    document.querySelector(".topbar")?.toggleAttribute("inert", on);
    document.querySelector(".page-wrap")?.toggleAttribute("inert", on);
  }

  function openCheckout() {
    if (!count()) return;
    clearTimeout(toast.timer);
    $("toast").classList.remove("show");
    closeBts();
    checkoutOpener = document.activeElement;
    document.body.classList.remove("order-confirmed");
    setPageInert(true);
    $("checkout").classList.add("open");
    $("checkout-body").hidden = false;
    $("order-confirmed").hidden = true;
    renderCheckout();
    const panel = $("checkout").querySelector(".panel");
    const first = focusablesIn(panel)[0] ?? $("close-checkout");
    first?.focus();
  }

  function closeCheckout() {
    $("checkout").classList.remove("open");
    $("order-confirmed").hidden = true;
    document.body.classList.remove("order-confirmed");
    setPageInert(false);
    const opener = checkoutOpener;
    checkoutOpener = null;
    if (opener && opener.isConnected && !opener.disabled) opener.focus();
    else document.querySelector("[data-plus]")?.focus();
  }

  async function placeOrder() {
    const place = $("place-order");
    if (place.disabled || !count()) return;
    place.disabled = true;
    place.textContent = "Placing order…";
    await quotePromise;
    if (quoteState.status !== "ok") {
      renderCheckout();
      return;
    }
    try {
      const payload = lines().map(({ id, name, price, qty }) => ({ id, name, price, qty }));
      const response = await fetch("/api/order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cart: payload }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Order could not be placed");
      const fs = await flagsmithReady;
      if (fs) {
        fs.trackEvent("order_placed", { value: data.total });
        await Promise.race([
          Promise.resolve(fs.flushEvents && fs.flushEvents()).catch(() => {}),
          new Promise((r) => setTimeout(r, 1500)),
        ]);
      }
      $("order-id").textContent = `#${data.orderId}`;
      $("order-eta").textContent = `${data.etaMins} min`;
      cart.clear();
      quoteState = { status: "idle" };
      renderCart();
      document.body.classList.add("order-confirmed");
      $("checkout-body").hidden = true;
      $("order-confirmed").hidden = false;
      $("confirmed-done")?.focus();
    } catch {
      place.disabled = false;
      renderCheckout();
      toast("Couldn't place your order — please try again");
    }
  }

  // ---- Event wiring
  document.querySelectorAll("[data-plus]").forEach((b) =>
    b.addEventListener("click", () => {
      const i = Number(b.dataset.plus);
      cart.set(i, (cart.get(i) ?? 0) + 1);
      renderCart();
      refreshQuote();
      toast(`${menu[i].name} added to bag`);
    }),
  );

  document.querySelectorAll("[data-minus]").forEach((b) =>
    b.addEventListener("click", () => {
      const i = Number(b.dataset.minus);
      cart.set(i, Math.max(0, (cart.get(i) ?? 0) - 1));
      renderCart();
      refreshQuote();
    }),
  );

  document.querySelector('[data-testid="open-checkout"]').addEventListener("click", openCheckout);
  $("close-checkout").addEventListener("click", closeCheckout);
  $("place-order").addEventListener("click", placeOrder);

  $("confirmed-done")?.addEventListener("click", () => {
    cart.clear();
    quoteState = { status: "idle" };
    renderCart();
    closeCheckout();
  });

  document.querySelectorAll("[data-chip]").forEach((chip) =>
    chip.addEventListener("click", () => {
      document.querySelectorAll("[data-chip]").forEach((c) => {
        const active = c === chip;
        c.classList.toggle("on", active);
        c.setAttribute("aria-selected", String(active));
      });
      document.querySelectorAll(".dish-card").forEach((card) => {
        card.hidden = chip.dataset.chip !== "All" && card.dataset.category !== chip.dataset.chip;
      });
    }),
  );

  $("persona").addEventListener("change", (e) => {
    location.href = `/?persona=${encodeURIComponent(e.target.value)}`;
  });

  $("try-pro-btn")?.addEventListener("click", () => {
    location.href = "/?persona=pro";
  });

  $("bts-toggle").addEventListener("click", () => {
    if ($("bts-drawer").hidden) openBts();
    else closeBts();
  });

  document.querySelectorAll("[data-open-bts]").forEach((btn) => btn.addEventListener("click", openBts));
  $("bts-close").addEventListener("click", closeBts);
  $("bts-backdrop").addEventListener("click", closeBts);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("bts-drawer").hidden) closeBts();
      else if ($("checkout").classList.contains("open")) closeCheckout();
    } else if (e.key === "Tab") {
      if (!$("bts-drawer").hidden) trapTab(e, $("bts-drawer"));
      else if ($("checkout").classList.contains("open")) trapTab(e, $("checkout").querySelector(".panel"));
    }
  });

  const chipsEl = $("chips");
  const chipsWrapEl = $("chips-wrap");
  function updateChipScroll() {
    if (!chipsEl || !chipsWrapEl) return;
    const canScroll = chipsEl.scrollWidth > chipsEl.clientWidth + 2;
    const atEnd = chipsEl.scrollLeft + chipsEl.clientWidth >= chipsEl.scrollWidth - 2;
    chipsWrapEl.classList.toggle("can-scroll", canScroll && !atEnd);
  }
  chipsEl?.addEventListener("scroll", updateChipScroll, { passive: true });
  window.addEventListener("resize", updateChipScroll, { passive: true });
  updateChipScroll();

  renderCart();
})();
