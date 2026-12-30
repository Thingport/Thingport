import { vi } from "vitest";
import { CASES } from "./cases";
import { runCases } from "./runCases";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

// The cells cases.test.ts leaves.
runCases(CASES.filter((_, index) => index % 2 === 1));
