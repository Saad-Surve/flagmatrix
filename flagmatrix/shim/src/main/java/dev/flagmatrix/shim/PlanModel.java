package dev.flagmatrix.shim;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.networknt.schema.JsonSchema;
import com.networknt.schema.JsonSchemaFactory;
import com.networknt.schema.SpecVersion;
import com.networknt.schema.ValidationMessage;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * The registered Plan. Validation = generated JSON Schema (packages/contracts/schema/plan.schema.json)
 * plus the cross-field rule JSON Schema cannot express (unique slot ids). The stored form mirrors what
 * zod's Plan.parse returns: unknown keys stripped, defaults filled, keys in schema order.
 */
final class PlanModel {
  record Slot(String id, JsonNode traits, JsonNode flagOverrides) {}

  /** Thrown with a human readable detail when a plan is rejected. */
  static final class InvalidPlanException extends Exception {
    InvalidPlanException(String message) { super(message); }
  }

  private static final Pattern SLOT_ID = Pattern.compile("slot_\\d+");
  private static final JsonSchema SCHEMA = loadSchema();

  final String runId;
  final ObjectNode json;
  final List<Slot> slots;
  private final Map<String, Slot> byId = new LinkedHashMap<>();

  private PlanModel(String runId, ObjectNode json, List<Slot> slots) {
    this.runId = runId;
    this.json = json;
    this.slots = slots;
    for (Slot s : slots) byId.put(s.id(), s);
  }

  Slot slot(String id) {
    return byId.get(id);
  }

  private static JsonSchema loadSchema() {
    try (InputStream in = PlanModel.class.getResourceAsStream("/plan.schema.json")) {
      if (in == null) throw new IllegalStateException("plan.schema.json is missing from the classpath");
      return JsonSchemaFactory.getInstance(SpecVersion.VersionFlag.V202012).getSchema(in);
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
  }

  /** Validates and normalises a parsed Plan document. */
  static PlanModel parse(JsonNode input) throws InvalidPlanException {
    Set<ValidationMessage> errors = SCHEMA.validate(input);
    if (!errors.isEmpty()) {
      List<String> lines = new ArrayList<>();
      for (ValidationMessage m : errors) lines.add(m.getMessage());
      lines.sort(null);
      throw new InvalidPlanException(String.join("; ", lines));
    }
    JsonNodeFactory f = JsonNodeFactory.instance;
    ObjectNode out = f.objectNode();
    copy(input, out, "runId", "matrixName", "strategy", "totalCombinations");
    var outSlots = out.putArray("slots");
    List<Slot> slots = new ArrayList<>();
    Set<String> seen = new HashSet<>();
    List<String> issues = new ArrayList<>();
    int index = 0;
    for (JsonNode s : input.get("slots")) {
      String id = s.get("id").asText();
      // JS "$" does not match before a trailing newline, Java's does.
      if (!SLOT_ID.matcher(id).matches()) issues.add("slots[" + index + "].id: slot ids look like \"slot_3\"");
      if (!seen.add(id)) issues.add("slots[" + index + "].id: duplicate slot id \"" + id + "\"");
      ObjectNode slot = outSlots.addObject();
      copy(s, slot, "id", "label", "picks", "traits");
      ObjectNode overrides = slot.putObject("flagOverrides");
      s.get("flagOverrides").fields().forEachRemaining((e) -> {
        ObjectNode o = overrides.putObject(e.getKey());
        o.set("enabled", e.getValue().get("enabled"));
        if (e.getValue().has("value")) o.set("value", e.getValue().get("value"));
      });
      JsonNode v = s.get("viewport");
      ObjectNode viewport = slot.putObject("viewport");
      copy(v, viewport, "id", "label", "width", "height");
      viewport.set("isMobile", v.has("isMobile") ? v.get("isMobile") : f.booleanNode(false));
      slot.set("baseline", s.has("baseline") ? s.get("baseline") : f.booleanNode(false));
      slot.set("extra", s.has("extra") ? s.get("extra") : f.booleanNode(false));
      slots.add(new Slot(id, slot.get("traits"), slot.get("flagOverrides")));
      index++;
    }
    if (!issues.isEmpty()) throw new InvalidPlanException(String.join("; ", issues));
    Json.normalize(out);
    return new PlanModel(out.get("runId").asText(), out, slots);
  }

  private static void copy(JsonNode from, ObjectNode to, String... keys) {
    for (String key : keys) to.set(key, from.get(key));
  }

}
