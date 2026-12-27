import { describe, expect, it } from "vitest";
import type { License } from "../../api/prints";
import { licenseSiteOf } from "./licenseSite";

const moved = { source_provider: "makerworld", files_provider: "printables" };
const license = (fields: Partial<License>) => ({ source: "provider", provider: null, ...fields }) as License;

describe("the site a model's licence is that of", () => {
  it("is the one it was read from", () => {
    expect(licenseSiteOf({ ...moved, license: license({ provider: "makerworld" }) })).toBe("makerworld");
    expect(licenseSiteOf({ ...moved, license: license({ provider: "printables" }) })).toBe("printables");
  });

  it("is the files' page's where none was stated, not that of a main source nobody asked", () => {
    expect(licenseSiteOf({ ...moved, license: null })).toBe("printables");
    // Picked by its owner: as listed, it'd be read there too.
    expect(licenseSiteOf({ ...moved, license: license({ source: "user" }) })).toBe("printables");
  });

  it("is its source where the instance names no other, and none for an upload", () => {
    expect(licenseSiteOf({ source_provider: "makerworld", license: null })).toBe("makerworld");
    expect(licenseSiteOf({ source_provider: null, license: null })).toBeNull();
  });
});
