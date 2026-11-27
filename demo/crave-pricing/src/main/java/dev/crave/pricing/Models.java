package dev.crave.pricing;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.util.List;
import java.util.Map;

/** Wire and domain types for the pricing service. Amounts are whole rupees. */
final class Models {
  private Models() {}

  @JsonIgnoreProperties(ignoreUnknown = true)
  record CartLine(String id, String name, int price, int qty) {}

  @JsonIgnoreProperties(ignoreUnknown = true)
  record QuoteRequest(
      String identity,
      Map<String, Object> traits,
      String checkoutFlow,
      List<CartLine> cart) {
    List<CartLine> lines() {
      return cart == null ? List.of() : cart;
    }

    String flow() {
      return checkoutFlow == null || checkoutFlow.isBlank() ? "classic" : checkoutFlow;
    }
  }

  /** delivery_eta_mode: JSON remote config. */
  @JsonIgnoreProperties(ignoreUnknown = true)
  record DeliveryConfig(int etaMins, int fee, String label, int freeAbove) {
    static DeliveryConfig standard() {
      return new DeliveryConfig(38, 0, "Standard", 0);
    }
  }

  /** member_discount: JSON remote config, enabled only for Crave Pro members. */
  @JsonIgnoreProperties(ignoreUnknown = true)
  record MemberDiscount(int discountPct) {}

  /** split_pay_config: JSON remote config. */
  @JsonIgnoreProperties(ignoreUnknown = true)
  record SplitPayConfig(int installments, int minOrderValue) {
    static SplitPayConfig defaults() {
      return new SplitPayConfig(3, 199);
    }
  }

  /** Everything the pricing logic needs from Flagsmith for one identity. */
  record PricingFlags(DeliveryConfig delivery, boolean surge, int surgeFee, SplitPayConfig splitPay, int memberDiscountPct) {
    static PricingFlags defaults() {
      return new PricingFlags(DeliveryConfig.standard(), false, 0, SplitPayConfig.defaults(), 0);
    }
  }

  record PaymentOption(String id, String label, String detail, Integer installments, Integer payNow) {}

  record Quote(
      int subtotal,
      int discount,
      int deliveryFee,
      int surge,
      int total,
      int etaMins,
      String etaLabel,
      String checkoutFlow,
      List<PaymentOption> paymentOptions) {}

  /** Thrown when a quote cannot be produced; mapped to HTTP 422. */
  static final class QuoteException extends RuntimeException {
    final String code;

    QuoteException(String code, String message) {
      super(message);
      this.code = code;
    }
  }
}
