package dev.flagmatrix.shim;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** application/x-www-form-urlencoded handling equivalent to WHATWG URLSearchParams. */
final class FormQuery {
  private final List<String[]> pairs = new ArrayList<>();

  FormQuery(String rawQuery) {
    if (rawQuery == null || rawQuery.isEmpty()) return;
    for (String segment : rawQuery.split("&", -1)) {
      if (segment.isEmpty()) continue;
      int eq = segment.indexOf('=');
      String name = eq < 0 ? segment : segment.substring(0, eq);
      String value = eq < 0 ? "" : segment.substring(eq + 1);
      pairs.add(new String[] {decode(name), decode(value)});
    }
  }

  String get(String name) {
    for (String[] pair : pairs) if (pair[0].equals(name)) return pair[1];
    return null;
  }

  void delete(String name) {
    pairs.removeIf((pair) -> pair[0].equals(name));
  }

  @Override public String toString() {
    StringBuilder sb = new StringBuilder();
    for (String[] pair : pairs) {
      if (sb.length() > 0) sb.append('&');
      sb.append(encode(pair[0])).append('=').append(encode(pair[1]));
    }
    return sb.toString();
  }

  static String decode(String input) {
    ByteArrayOutputStream out = new ByteArrayOutputStream(input.length());
    byte[] raw = input.getBytes(StandardCharsets.UTF_8);
    for (int i = 0; i < raw.length; i++) {
      byte b = raw[i];
      if (b == '+') out.write(' ');
      else if (b == '%' && i + 2 < raw.length && hex(raw[i + 1]) >= 0 && hex(raw[i + 2]) >= 0) {
        out.write(hex(raw[i + 1]) * 16 + hex(raw[i + 2]));
        i += 2;
      } else out.write(b);
    }
    return out.toString(StandardCharsets.UTF_8);
  }

  private static int hex(byte b) {
    if (b >= '0' && b <= '9') return b - '0';
    if (b >= 'a' && b <= 'f') return b - 'a' + 10;
    if (b >= 'A' && b <= 'F') return b - 'A' + 10;
    return -1;
  }

  static String encode(String input) {
    StringBuilder sb = new StringBuilder();
    for (byte b : input.getBytes(StandardCharsets.UTF_8)) {
      int c = b & 0xff;
      if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '*' || c == '-' || c == '.' || c == '_') sb.append((char) c);
      else if (c == ' ') sb.append('+');
      else sb.append('%').append("0123456789ABCDEF".charAt(c >> 4)).append("0123456789ABCDEF".charAt(c & 15));
    }
    return sb.toString();
  }
}
