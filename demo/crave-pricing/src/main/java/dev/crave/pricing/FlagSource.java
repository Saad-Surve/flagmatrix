package dev.crave.pricing;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.flagsmith.FlagsmithClient;
import com.flagsmith.config.FlagsmithConfig;
import com.flagsmith.config.Retry;
import com.flagsmith.models.BaseFlag;
import com.flagsmith.models.Flags;
import dev.crave.pricing.Models.*;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Evaluates the pricing flags for one identity with the Flagsmith Java SDK (remote evaluation).
 * FLAGSMITH_API_URL points at the FlagMatrix Safe Shim; ordinary traffic passes straight through
 * to Flagsmith, identities of the form fm:&lt;slot&gt;:&lt;user&gt; get the preview tile's persona and flags.
 */
class FlagSource {
  private static final Logger log = LoggerFactory.getLogger(FlagSource.class);
  private static final ObjectMapper JSON = new ObjectMapper();

  private final String apiUrl;
  private final String envKeyOverride;
  private final Path seedFile;
  private volatile FlagsmithClient client;
  private volatile String clientKey;

  FlagSource(String apiUrl, String envKeyOverride, Path seedFile) {
    this.apiUrl = apiUrl.endsWith("/") ? apiUrl : apiUrl + "/";
    this.envKeyOverride = envKeyOverride;
    this.seedFile = seedFile;
  }

  PricingFlags evaluate(String identity, Map<String, Object> traits) {
    FlagsmithClient sdk = client();
    if (sdk == null) {
      log.warn("flags identity={} source=defaults reason=no-environment-key", identity);
      return PricingFlags.defaults();
    }
    try {
      boolean preview = identity.startsWith("fm:");
      Flags flags = sdk.getIdentityFlags(identity, traits == null ? Map.of() : traits, preview);
      DeliveryConfig delivery = json(flags, "delivery_eta_mode", DeliveryConfig.class, DeliveryConfig.standard());
      SplitPayConfig split = json(flags, "split_pay_config", SplitPayConfig.class, SplitPayConfig.defaults());
      int discountPct = json(flags, "member_discount", MemberDiscount.class, new MemberDiscount(0)).discountPct();
      boolean surge = flags.isFeatureEnabled("surge_fee_banner");
      int surgeFee = surge ? surgeFee(flags) : 0;
      log.info("flags identity={} source=flagsmith eta={}min/{} fee={} discountPct={} surge={} splitMin={}",
          identity, delivery.etaMins(), delivery.label(), delivery.fee(), discountPct, surge,
          split.minOrderValue());
      return new PricingFlags(delivery, surge, surgeFee, split, discountPct);
    } catch (Exception e) {
      log.warn("flags identity={} source=defaults reason={}", identity, e.toString());
      return PricingFlags.defaults();
    }
  }

  private static int surgeFee(Flags flags) throws Exception {
    Object raw = flags.getFeatureValue("surge_fee_banner");
    if (raw == null) return 19;
    return JSON.readTree(String.valueOf(raw)).path("surgeFee").asInt(19);
  }

  private static <T> T json(Flags flags, String name, Class<T> type, T fallback) throws Exception {
    if (!flags.isFeatureEnabled(name)) return fallback;
    Object raw = flags.getFeatureValue(name);
    if (raw == null || String.valueOf(raw).isBlank()) return fallback;
    try {
      return JSON.readValue(String.valueOf(raw), type);
    } catch (Exception e) {
      log.warn("flag {} holds malformed JSON, using default: {}", name, e.getMessage());
      return fallback;
    }
  }

  private synchronized FlagsmithClient client() {
    String key = environmentKey();
    if (key == null) return null;
    if (client != null && key.equals(clientKey)) return client;
    FlagsmithConfig config = FlagsmithConfig.newBuilder()
        .baseUri(apiUrl)
        .connectTimeout(2000)
        .readTimeout(3000)
        .retries(new Retry(0))
        .withEnableAnalytics(false)
        .build();
    client = FlagsmithClient.newBuilder()
        .setApiKey(key)
        .withConfiguration(config)
        .setDefaultFlagValueFunction(name -> {
          BaseFlag flag = new BaseFlag();
          flag.setFeatureName(name);
          flag.setEnabled(false);
          return flag;
        })
        .build();
    clientKey = key;
    log.info("Flagsmith SDK ready: apiUrl={} environment={}", apiUrl, key);
    return client;
  }

  private String environmentKey() {
    if (envKeyOverride != null && !envKeyOverride.isBlank()) return envKeyOverride;
    if (seedFile == null) return null;
    try {
      String key = JSON.readTree(Files.readString(seedFile)).path("environmentKey").asText(null);
      return key == null || key.isBlank() ? null : key;
    } catch (Exception e) {
      return null;
    }
  }
}
