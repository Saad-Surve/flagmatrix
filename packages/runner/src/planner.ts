import { randomUUID } from "node:crypto";
import { parseMatrix, Plan, type Dimension, type Matrix, type PersonaValue, type Slot, type Viewport } from "@flagmatrix/contracts";

type Row = number[];

export function generatePlan(input: unknown, runId: string = randomUUID()): Plan {
  const matrix = parseMatrix(input);
  const dimensions = matrix.dimensions;
  const sizes = dimensions.map((dimension) => dimension.values.length);
  const totalCombinations = sizes.reduce((total, size) => total * size, 1);
  const requestedMode = matrix.strategy.mode;
  const strategy = requestedMode === "exhaustive" ||
    (requestedMode === "auto" && totalCombinations <= matrix.strategy.exhaustiveMax)
    ? "exhaustive" : "pairwise";

  const baseline = dimensions.map((dimension) => {
    const control = dimension.kind === "flag" ? dimension.values.findIndex((value) => value.control) : -1;
    return control >= 0 ? control : 0;
  });
  let rows: Row[];
  if (strategy === "exhaustive") {
    rows = cartesianRows(sizes);
    if (!rows.some((row) => sameRow(row, baseline))) rows.unshift(baseline);
  } else {
    rows = pairwiseRows(sizes, baseline);
  }

  const slots: Slot[] = rows.map((row, index) => makeSlot(dimensions, row, matrix.viewport, `slot_${index + 1}`, false));
  for (const extra of matrix.extraTiles) {
    const row = dimensions.map((dimension, index) => {
      if (extra.picks === "baseline") return baseline[index]!;
      const selected = extra.picks[dimension.id];
      if (!selected) return baseline[index]!;
      return dimension.values.findIndex((value) => value.id === selected);
    });
    slots.push(makeSlot(dimensions, row, extra.viewport, `slot_${slots.length + 1}`, true));
  }
  return Plan.parse({ runId, matrixName: matrix.name, strategy, totalCombinations, slots });
}

function cartesianRows(sizes: number[]): Row[] {
  let rows: Row[] = [[]];
  for (const size of sizes) rows = rows.flatMap((prefix) => Array.from({ length: size }, (_, value) => [...prefix, value]));
  return rows;
}

function pairwiseRows(sizes: number[], baseline: Row): Row[] {
  if (sizes.length === 1) return Array.from({ length: sizes[0]! }, (_, value) => [value]).sort((a, b) => Number(sameRow(a, baseline)) * -1 || a[0]! - b[0]!);
  const requirements = new Set<string>();
  for (let i = 0; i < sizes.length; i++) {
    for (let a = 0; a < sizes[i]!; a++) requirements.add(`v:${i}:${a}`);
    for (let j = i + 1; j < sizes.length; j++) {
      for (let a = 0; a < sizes[i]!; a++) {
        for (let b = 0; b < sizes[j]!; b++) requirements.add(`p:${i}:${a}:${j}:${b}`);
      }
    }
  }
  const candidates = new Map<string, Row>();
  const add = (row: Row) => candidates.set(row.join(","), row);
  add(baseline);
  for (let i = 0; i < sizes.length; i++) {
    for (let a = 0; a < sizes[i]!; a++) {
      const row = [...baseline];
      row[i] = a;
      add(row);
    }
    for (let j = i + 1; j < sizes.length; j++) {
      for (let a = 0; a < sizes[i]!; a++) {
        for (let b = 0; b < sizes[j]!; b++) {
          const row = [...baseline];
          row[i] = a;
          row[j] = b;
          add(row);
        }
      }
    }
  }
  const remaining = new Set(requirements);
  const selected: Row[] = [];
  const addSelected = (row: Row) => {
    if (selected.some((existing) => sameRow(existing, row))) return;
    selected.push(row);
    for (const requirement of covered(row)) remaining.delete(requirement);
  };
  addSelected(baseline);
  const sortedCandidates = [...candidates.values()].sort(compareRows);
  while (remaining.size) {
    let best: Row | undefined;
    let bestCount = -1;
    for (const candidate of sortedCandidates) {
      if (selected.some((row) => sameRow(row, candidate))) continue;
      let count = 0;
      for (const item of covered(candidate)) if (remaining.has(item)) count++;
      if (count > bestCount) {
        best = candidate;
        bestCount = count;
      }
    }
    if (!best || bestCount <= 0) throw new Error("could not construct complete pairwise coverage");
    addSelected(best);
  }
  return selected;

  function covered(row: Row): string[] {
    const result = row.map((value, dimension) => `v:${dimension}:${value}`);
    for (let i = 0; i < row.length; i++) {
      for (let j = i + 1; j < row.length; j++) result.push(`p:${i}:${row[i]}:${j}:${row[j]}`);
    }
    return result;
  }
}

function compareRows(a: Row, b: Row): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

function sameRow(a: Row, b: Row): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function makeSlot(dimensions: Dimension[], row: Row, viewport: Viewport, id: string, extra: boolean): Slot {
  const picks: Record<string, string> = {};
  const flagOverrides: Record<string, { enabled: boolean; value?: string | number | boolean | null }> = {};
  let traits: Record<string, string | number | boolean> = {};
  const labels: string[] = [];
  dimensions.forEach((dimension, index) => {
    const value = dimension.values[row[index] ?? 0]!;
    picks[dimension.id] = value.id;
    labels.push(value.label);
    if (dimension.kind === "persona") traits = { ...(value as PersonaValue).traits };
    else {
      const flagValue = value as Extract<Dimension, { kind: "flag" }>["values"][number];
      flagOverrides[dimension.feature] = {
        enabled: flagValue.enabled,
        ...(Object.hasOwn(flagValue, "value") ? { value: flagValue.value } : {}),
      };
    }
  });
  const isBaseline = dimensions.every((dimension, index) => {
    const control = dimension.kind === "flag" ? dimension.values.findIndex((value) => value.control) : -1;
    return row[index] === (control >= 0 ? control : 0);
  });
  return {
    id,
    label: `${labels.join(" · ")}${extra ? ` · ${viewport.label}` : ""}`,
    picks,
    traits,
    flagOverrides,
    viewport,
    baseline: isBaseline,
    extra,
  };
}

export function getFlow(matrix: Matrix, flowId?: string) {
  const flow = flowId ? matrix.flows.find((candidate) => candidate.id === flowId) : matrix.flows[0];
  if (!flow) throw new Error(`Unknown flow "${flowId}"`);
  return flow;
}
