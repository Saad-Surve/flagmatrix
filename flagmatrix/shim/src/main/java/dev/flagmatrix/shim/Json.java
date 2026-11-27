package dev.flagmatrix.shim;

import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.SerializableString;
import com.fasterxml.jackson.core.io.CharacterEscapes;
import com.fasterxml.jackson.core.io.SerializedString;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.json.JsonMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.util.RawValue;
import java.io.IOException;
import java.math.BigDecimal;
import java.util.Iterator;
import java.util.Map;

/**
 * JSON helpers that reproduce the output of JavaScript's JSON.parse / JSON.stringify closely
 * enough for byte-level parity with the TypeScript shim (number formatting, control-char escapes).
 */
final class Json {
  private static final ObjectMapper MAPPER;

  static {
    JsonFactory factory = new JsonFactory();
    factory.setCharacterEscapes(new JsLikeEscapes());
    MAPPER = JsonMapper.builder(factory)
        .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
        .build();
  }

  private Json() {}

  static ObjectMapper mapper() {
    return MAPPER;
  }

  /** Strict parse: whole input must be exactly one JSON value (like JSON.parse). */
  static JsonNode parse(byte[] bytes) throws IOException {
    JsonNode node = MAPPER.readTree(bytes);
    if (node == null || node.isMissingNode()) throw new IOException("Unexpected end of JSON input");
    return node;
  }

  static String stringify(JsonNode node) {
    try {
      return MAPPER.writeValueAsString(normalize(node));
    } catch (JsonProcessingException e) {
      throw new IllegalStateException(e);
    }
  }

  static byte[] stringifyBytes(JsonNode node) {
    return stringify(node).getBytes(java.nio.charset.StandardCharsets.UTF_8);
  }

  /** Rewrites floating point nodes to the text JS would print (1.0 becomes 1). Mutates containers in place. */
  static JsonNode normalize(JsonNode node) {
    if (needsRewrite(node)) return raw(jsNumber(node.doubleValue()));
    if (node instanceof ObjectNode object) {
      for (Iterator<Map.Entry<String, JsonNode>> it = object.fields(); it.hasNext();) {
        Map.Entry<String, JsonNode> entry = it.next();
        JsonNode child = entry.getValue();
        if (needsRewrite(child) || child.isContainerNode()) entry.setValue(normalize(child));
      }
    } else if (node instanceof ArrayNode array) {
      for (int i = 0; i < array.size(); i++) {
        JsonNode child = array.get(i);
        if (needsRewrite(child) || child.isContainerNode()) array.set(i, normalize(child));
      }
    }
    return node;
  }

  /** Floats, and integers beyond 2^53 (JS parses those to a double and prints the rounded value). */
  private static boolean needsRewrite(JsonNode node) {
    if (node.isFloatingPointNumber() || node.isBigInteger()) return true;
    return node.isIntegralNumber() && Math.abs(node.longValue()) > 9007199254740992L;
  }

  private static JsonNode raw(String text) {
    return com.fasterxml.jackson.databind.node.JsonNodeFactory.instance.pojoNode(new RawValue(text));
  }

  /** Number::toString from ECMA-262. */
  static String jsNumber(double d) {
    if (Double.isNaN(d) || Double.isInfinite(d)) return "null";
    if (d == 0) return "0";
    String sign = d < 0 ? "-" : "";
    BigDecimal bd = new BigDecimal(Double.toString(Math.abs(d))).stripTrailingZeros();
    String digits = bd.unscaledValue().toString();
    int k = digits.length();
    int n = k - bd.scale();
    String out;
    if (k <= n && n <= 21) out = digits + "0".repeat(n - k);
    else if (0 < n && n <= 21) out = digits.substring(0, n) + "." + digits.substring(n);
    else if (-6 < n && n <= 0) out = "0." + "0".repeat(-n) + digits;
    else {
      int e = n - 1;
      String exp = "e" + (e < 0 ? "-" : "+") + Math.abs(e);
      out = k == 1 ? digits + exp : digits.charAt(0) + "." + digits.substring(1) + exp;
    }
    return sign + out;
  }

  /** JS writes control characters as lowercase \\u00xx; Jackson defaults to uppercase. */
  private static final class JsLikeEscapes extends CharacterEscapes {
    private final int[] table;

    JsLikeEscapes() {
      table = CharacterEscapes.standardAsciiEscapesForJSON();
      table[0x7f] = 0; // JS leaves DEL alone
      for (int c = 0; c < 0x20; c++) if (table[c] == CharacterEscapes.ESCAPE_STANDARD) table[c] = CharacterEscapes.ESCAPE_CUSTOM;
    }

    @Override public int[] getEscapeCodesForAscii() { return table; }

    @Override public SerializableString getEscapeSequence(int ch) {
      return ch < 0x20 ? new SerializedString(String.format("\\u%04x", ch)) : null;
    }
  }

}
