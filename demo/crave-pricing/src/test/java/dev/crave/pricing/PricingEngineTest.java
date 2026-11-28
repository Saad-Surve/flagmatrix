package dev.crave.pricing;

import static org.junit.jupiter.api.Assertions.*;

import dev.crave.pricing.Models.*;
import java.util.List;
import org.junit.jupiter.api.Test;

class PricingEngineTest {
  private final PricingEngine engine = new PricingEngine();
  private final List<CartLine> burger = List.of(new CartLine("metro-burger", "Metro Smash Burger", 249, 1));

  private static QuoteRequest request(String flow, List<CartLine> cart) {
    return new QuoteRequest("u1", null, flow, cart);
  }

  private static PricingFlags flags(DeliveryConfig delivery, boolean surge) {
    return flags(delivery, surge, 0);
  }

  private static PricingFlags flags(DeliveryConfig delivery, boolean surge, int memberDiscountPct) {
    return new PricingFlags(delivery, surge, 19, new SplitPayConfig(3, 240), memberDiscountPct);
  }

  @Test
  void standardDeliveryIsFreeWithNoSurge() {
    Quote quote = engine.quote(request("classic", burger), flags(DeliveryConfig.standard(), false));
    assertEquals(249, quote.subtotal());
    assertEquals(0, quote.deliveryFee());
    assertEquals(249, quote.total());
    assertEquals(38, quote.etaMins());
    assertEquals(2, quote.paymentOptions().size());
  }

  @Test
  void freeMetroPaysExpressFeeAndSurge() {
    Quote quote = engine.quote(request("classic", burger), flags(new DeliveryConfig(18, 29, "Express", 0), true));
    assertEquals(29, quote.deliveryFee());
    assertEquals(19, quote.surge());
    assertEquals(297, quote.total());
    assertEquals("Express", quote.etaLabel());
  }

  @Test
  void freeDeliveryThresholdWaivesFee() {
    var delivery = new DeliveryConfig(18, 29, "Express", 300);
    List<CartLine> cart = List.of(new CartLine("a", "A", 249, 1), new CartLine("b", "B", 99, 1));
    assertEquals(0, engine.quote(request("classic", cart), flags(delivery, false)).deliveryFee());
    assertEquals(29, engine.quote(request("classic", burger), flags(delivery, false)).deliveryFee());
  }

  @Test
  void discountIsRoundedDown() {
    var delivery = new DeliveryConfig(26, 0, "Priority", 0);
    Quote quote = engine.quote(request("classic", burger), flags(delivery, false, 10));
    assertEquals(24, quote.discount());
    assertEquals(225, quote.total());
  }

  @Test
  void emptyCartTotalsZeroButKeepsEta() {
    Quote quote = engine.quote(request("classic", List.of()), flags(new DeliveryConfig(18, 29, "Express", 0), true));
    assertEquals(0, quote.total());
    assertEquals(0, quote.surge());
    assertEquals(18, quote.etaMins());
  }

  @Test
  void splitPaySchedulesInstalments() {
    Quote quote = engine.quote(request("split_pay", burger), flags(new DeliveryConfig(18, 29, "Express", 0), true));
    PaymentOption option = quote.paymentOptions().get(0);
    assertEquals("split", option.id());
    assertEquals(3, option.installments());
    assertEquals(297, quote.total());
    assertEquals(99, option.payNow());
  }

  @Test
  void splitPayRejectsOrdersBelowMinimum() {
    List<CartLine> drink = List.of(new CartLine("mango-fizz", "Alphonso Mango Fizz", 99, 1));
    var error = assertThrows(QuoteException.class,
        () -> engine.quote(request("split_pay", drink), flags(DeliveryConfig.standard(), false)));
    assertEquals("split_pay_unavailable", error.code);
  }

  @Test
  void splitPayOnStandardDeliveryWorks() {
    Quote quote = engine.quote(request("split_pay", burger), flags(DeliveryConfig.standard(), false));
    assertEquals(83, quote.paymentOptions().get(0).payNow());
  }
}
