package dev.flagmatrix.shim;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** fm:&lt;slot&gt;:&lt;id&gt; identities (contracts/src/identity.ts). */
record PreviewIdentity(String slotId, String userId) {
  // JS "." excludes \n \r     and "$" matches only at the very end.
  private static final Pattern PATTERN = Pattern.compile("^fm:(slot_\\d+):([^\\n\\r\\u2028\\u2029]+)\\z");

  static PreviewIdentity decode(String identifier) {
    Matcher m = PATTERN.matcher(identifier);
    return m.matches() ? new PreviewIdentity(m.group(1), m.group(2)) : null;
  }
}
