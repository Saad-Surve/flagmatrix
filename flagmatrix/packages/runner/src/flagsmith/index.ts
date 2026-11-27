export * from "./admin.js";
export * from "./describe.js";
export { generateMatrix, verifyPersonas, type GenerateOptions, type GenerateResult } from "./generate.js";
export type { Condition, Rule, Segment, Persona } from "./derive.js";
export { derivePersonas, evaluateSegment, remapExtraTiles } from "./derive.js";
