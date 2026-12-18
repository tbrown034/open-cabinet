import { describe, expect, it } from "vitest";
import { BASELINE_KEYS, checkDataBaseline, type DataBaseline } from "./data-baseline";

const initial: DataBaseline = {
  officialCount: 2, officialSlugs: ["a", "b"], counted: 90, preserved: 93,
  rows278T: 51, trumpTotal: 45, trump278T: 18,
};
const growth = { ...initial, officialCount: 3, officialSlugs: ["a", "b", "c"], counted: 94, preserved: 97, rows278T: 55 };
const check = (current: DataBaseline, rebaseline = true) =>
  checkDataBaseline(initial, current, current.officialSlugs, current.officialSlugs, rebaseline);

describe("reviewed data baseline", () => {
  it("requires explicit rebaselining for growth and accepts an unchanged release", () => {
    expect(() => check(initial, false)).not.toThrow();
    expect(() => check(growth, false)).toThrow("officialCount");
    expect(() => check(growth)).not.toThrow();
  });
  it("catches a missing official even if the overall count grew", () => {
    expect(() => check({ ...growth, officialSlugs: ["b", "c", "d"] })).toThrow("Missing previously tracked official: a");
  });
  it("checks metadata, uniqueness, index and source membership before writing", () => {
    expect(() => check({ ...growth, officialCount: 4 })).toThrow("count");
    expect(() => check({ ...growth, officialSlugs: ["a", "b", "b"] })).toThrow("unique");
    expect(() => checkDataBaseline(initial, growth, ["a", "b"], growth.officialSlugs, true)).toThrow("index");
    expect(() => checkDataBaseline(initial, growth, growth.officialSlugs, ["a", "b", "d"], true)).toThrow("source files");
  });
  it.each(BASELINE_KEYS)("blocks a falling %s on rebaseline", (key) => {
    expect(() => check({ ...initial, [key]: initial[key] - 1 })).toThrow();
  });
  it("refuses malformed baseline entries", () => {
    expect(() => checkDataBaseline({ ...initial, counted: NaN }, initial, ["a", "b"], ["a", "b"], true)).toThrow("Invalid total");
  });
});
