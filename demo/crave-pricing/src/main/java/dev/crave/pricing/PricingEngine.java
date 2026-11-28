package dev.crave.pricing;

import dev.crave.pricing.Models.*;
import java.util.ArrayList;
import java.util.List;

/** Pure pricing logic: cart + flag state in, quote out. */
final class PricingEngine {

  Quote quote(QuoteRequest request, PricingFlags flags) {
    DeliveryConfig delivery = flags.delivery();
    int subtotal = request.lines().stream().mapToInt(line -> line.price() * Math.max(0, line.qty())).sum();
    boolean empty = subtotal == 0;

    int discount = subtotal * flags.memberDiscountPct() / 100;
    int deliveryFee = delivery.freeAbove() > 0 && subtotal >= delivery.freeAbove() ? 0 : delivery.fee();
    int surge = flags.surge() && !empty ? flags.surgeFee() : 0;
    int total = empty ? 0 : subtotal - discount + deliveryFee + surge;

    List<PaymentOption> options = new ArrayList<>();
    if ("split_pay".equals(request.flow())) {
      options.add(splitPayOption(subtotal, discount, total, flags.splitPay(), empty));
    } else {
      options.add(new PaymentOption("cod", "Pay on delivery", "Cash or UPI to the rider", null, null));
      options.add(new PaymentOption("online", "UPI, cards and wallets", "Pay securely now", null, null));
    }
    return new Quote(subtotal, discount, deliveryFee, surge, total, delivery.etaMins(), delivery.label(),
        request.flow(), options);
  }

  private PaymentOption splitPayOption(int subtotal, int discount, int total, SplitPayConfig config, boolean empty) {
    int n = Math.max(2, config.installments());
    if (empty) {
      return new PaymentOption("split", "Split Pay", "Add items to see your schedule", n, null);
    }
    int orderValue = subtotal - discount;
    if (orderValue < config.minOrderValue()) {
      throw new QuoteException("split_pay_unavailable",
          "Split Pay needs an order of at least ₹" + config.minOrderValue());
    }
    int each = total / n;
    int payNow = total - each * (n - 1);
    return new PaymentOption("split", "Pay in " + n,
        "₹" + payNow + " today, then " + (n - 1) + " × ₹" + each + " every week", n, payNow);
  }
}
