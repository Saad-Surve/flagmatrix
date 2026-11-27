/**
 * Plain-English descriptions of Flagsmith segment rules, e.g.
 * `plan EQUAL free` AND `city_tier EQUAL metro` -> "plan is free and city tier is metro".
 */
import type { Condition, Rule } from "./derive.js";

type Kind = "and" | "or" | "atom";
interface Phrase { text: string; kind: Kind }

export function humanizeTrait(property: string): string {
  const spaced = property.replace(/[_-]+/g, " ").trim();
  return spaced || property;
}

const POSITIVE: Record<string, string> = {
  EQUAL: "is", NOT_EQUAL: "is not",
  GREATER_THAN: "is greater than", GREATER_THAN_INCLUSIVE: "is at least",
  LESS_THAN: "is less than", LESS_THAN_INCLUSIVE: "is at most",
  CONTAINS: "contains", NOT_CONTAINS: "does not contain",
  REGEX: "matches the pattern", NOT_REGEX: "does not match the pattern",
  IN: "is one of", NOT_IN: "is not one of",
  IS_SET: "is set", IS_NOT_SET: "is not set",
};

const NEGATED: Record<string, string> = {
  EQUAL: "NOT_EQUAL", NOT_EQUAL: "EQUAL",
  GREATER_THAN: "LESS_THAN_INCLUSIVE", LESS_THAN_INCLUSIVE: "GREATER_THAN",
  GREATER_THAN_INCLUSIVE: "LESS_THAN", LESS_THAN: "GREATER_THAN_INCLUSIVE",
  CONTAINS: "NOT_CONTAINS", NOT_CONTAINS: "CONTAINS",
  REGEX: "NOT_REGEX", NOT_REGEX: "REGEX",
  IN: "NOT_IN", NOT_IN: "IN",
  IS_SET: "IS_NOT_SET", IS_NOT_SET: "IS_SET",
};

function conditionText(condition: Condition, negate: boolean): string {
  const trait = humanizeTrait(condition.property);
  const value = (condition.value ?? "").toString();
  let operator = condition.operator;
  if (operator === "PERCENTAGE_SPLIT") {
    return `${condition.property ? trait : "the user"} ${negate ? "does not fall" : "falls"} in a ${value || "?"}% rollout`;
  }
  if (operator === "MODULO") {
    const [divisor, remainder] = value.split("|");
    return `${trait} divided by ${divisor ?? "?"} ${negate ? "does not leave" : "leaves"} a remainder of ${remainder ?? "?"}`;
  }
  if (negate) {
    const flipped = NEGATED[operator];
    if (!flipped) return `not (${trait} ${operator.toLowerCase().replace(/_/g, " ")} ${value})`.trim();
    operator = flipped;
  }
  const phrase = POSITIVE[operator];
  if (!phrase) return `${trait} ${operator.toLowerCase().replace(/_/g, " ")}${value ? ` ${value}` : ""}`;
  if (operator === "IS_SET" || operator === "IS_NOT_SET") return `${trait} ${phrase}`;
  if (operator === "IN" || operator === "NOT_IN") {
    const items = value.split(",").map((item) => item.trim()).filter(Boolean);
    return `${trait} ${phrase} ${joinList(items, "or")}`;
  }
  if (operator === "REGEX" || operator === "NOT_REGEX") return `${trait} ${phrase} ${value}`;
  return `${trait} ${phrase} ${value}`;
}

export function describeCondition(condition: Condition): string {
  return conditionText(condition, false);
}

function joinList(items: string[], word: "and" | "or"): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} ${word} ${items[items.length - 1]}`;
}

function describeRule(rule: Rule): Phrase | undefined {
  const children: Array<{ condition?: Condition; phrase?: Phrase }> = [
    ...(rule.conditions ?? []).map((condition) => ({ condition })),
    ...(rule.rules ?? []).map((child) => ({ phrase: describeRule(child) })).filter((entry) => entry.phrase),
  ];
  if (children.length === 0) return undefined;

  // NONE = "not (any of the children)"; with a single child it reads as plain negation.
  if (rule.type === "NONE") {
    if (children.length === 1) {
      const only = children[0]!;
      if (only.condition) return { text: conditionText(only.condition, true), kind: "atom" };
      const inner = only.phrase!;
      return { text: `not ${inner.kind === "atom" ? inner.text : `(${inner.text})`}`, kind: "atom" };
    }
    const any = describeRule({ ...rule, type: "ANY" })!;
    return { text: `not ${any.text}`, kind: "atom" };
  }

  const parts: Phrase[] = children.map((child) =>
    child.condition ? { text: conditionText(child.condition, false), kind: "atom" as const } : child.phrase!);
  if (parts.length === 1) return parts[0]!;
  if (rule.type === "ANY") {
    const text = `either ${joinWith(parts.map((part) => wrap(part, "or")), "or")}`;
    return { text, kind: "or" };
  }
  return { text: joinWith(parts.map((part) => wrap(part, "and")), "and"), kind: "and" };
}

/** Parenthesise an "A and B" phrase inside an "or" list; "either ... or ..." is self-delimiting. */
function wrap(phrase: Phrase, joiner: "and" | "or"): string {
  return joiner === "or" && phrase.kind === "and" ? `(${phrase.text})` : phrase.text;
}

function joinWith(parts: string[], word: "and" | "or"): string {
  if (parts.length === 2) return `${parts[0]} ${word} ${parts[1]}`;
  return joinList(parts, word);
}

/** Segment rules (top-level rules are all required) in plain English; "everyone" when empty. */
export function describeSegment(rules: Rule[] | undefined | null): string {
  const phrases = (rules ?? []).map((rule) => describeRule(rule)).filter((phrase): phrase is Phrase => !!phrase);
  if (phrases.length === 0) return "everyone";
  if (phrases.length === 1) return phrases[0]!.text;
  return joinWith(phrases.map((phrase) => wrap(phrase, "and")), "and");
}
