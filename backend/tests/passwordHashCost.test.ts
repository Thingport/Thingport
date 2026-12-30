import { describe, expect, it } from "vitest";
import { passwordHashCost } from "../src/config";

describe("passwordHashCost", () => {
  it("is 12, and only lower in the test suite's own processes", () => {
    expect(passwordHashCost({})).toBe(12);
    expect(passwordHashCost({ NODE_ENV: "production", VITEST: "true" })).toBe(12);
    expect(passwordHashCost({ NODE_ENV: "test" })).toBe(12);
    expect(passwordHashCost()).toBe(4);
  });
});
