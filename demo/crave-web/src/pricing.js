// Client for crave-pricing (Java). The same identity crave-web uses for its own flag
// evaluation is forwarded, so in a FlagMatrix preview tile (`fm:<slot>:<user>`) the
// pricing service's server-side flags are evaluated for that tile too.
const base = (process.env.PRICING_URL ?? "http://localhost:8080").replace(/\/+$/, "");

/**
 * @returns {{ ok: true, quote: object } | { ok: false, status: number, error: string, message: string }}
 */
export async function requestQuote({ identity, traits, checkoutFlow, cart }) {
  try {
    const response = await fetch(`${base}/quote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identity, traits, checkoutFlow, cart }),
      signal: AbortSignal.timeout(4000),
    });
    const body = await response.json().catch(() => ({}));
    if (response.ok) return { ok: true, quote: body };
    return { ok: false, status: response.status, error: body.error ?? "pricing_error", message: body.message ?? "Pricing failed" };
  } catch (error) {
    return { ok: false, status: 503, error: "pricing_unreachable", message: error instanceof Error ? error.message : String(error) };
  }
}
