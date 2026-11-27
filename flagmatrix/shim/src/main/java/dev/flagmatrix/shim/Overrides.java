package dev.flagmatrix.shim;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;

/** Applies a slot's flagOverrides to a Flagsmith response, in place. */
final class Overrides {
  private Overrides() {}

  static void apply(JsonNode payload, JsonNode overrides) {
    visit(payload, overrides);
  }

  private static void visit(JsonNode value, JsonNode overrides) {
    if (value instanceof ArrayNode array) {
      for (JsonNode child : array) visit(child, overrides);
      return;
    }
    if (!(value instanceof ObjectNode object)) return;
    String featureName = null;
    JsonNode feature = object.get("feature");
    if (feature instanceof ObjectNode f && f.get("name") != null && f.get("name").isTextual()) featureName = f.get("name").asText();
    if (featureName == null) {
      JsonNode alt = object.get("feature_name");
      if (alt != null && alt.isTextual()) featureName = alt.asText();
    }
    if (featureName != null && !featureName.isEmpty() && overrides.has(featureName)) {
      JsonNode override = overrides.get(featureName);
      object.set("enabled", override.get("enabled"));
      if (override.has("value")) {
        object.set("value", override.get("value"));
        object.set("feature_state_value", override.get("value"));
      }
      if (object.get("metadata") instanceof ObjectNode metadata) metadata.remove("experiment");
    }
    ArrayList<JsonNode> children = new ArrayList<>(object.size());
    object.elements().forEachRemaining(children::add);
    for (JsonNode child : children) visit(child, overrides);
  }
}
