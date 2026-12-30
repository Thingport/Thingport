import { describe, expect, it } from "vitest";
import lockupColor from "../assets/logos/thingport-lockup-compact-color.svg?raw";
import lockupOnDark from "../assets/logos/thingport-lockup-compact-on-dark.svg?raw";
import { splitLogo } from "./useBrandLogo";

// LogoCatch lifts the first face and drops a model between the other two.
describe("splitLogo", () => {
  it.each([
    ["light", lockupColor],
    ["dark", lockupOnDark],
  ])("takes the cube's three faces out of the %s logo, the top one first", (_, svg) => {
    const { frame, faces } = splitLogo(svg);
    expect(faces).toHaveLength(3);
    expect(frame).not.toMatch(/#00b800/i);
    const top = (d: string) => Math.min(...[...d.matchAll(/[ ,](\d+\.?\d*)(?=[A-Z])/g)].map((m) => Number(m[1])));
    expect(top(faces[0])).toBeLessThan(Math.min(top(faces[1]), top(faces[2])));
  });
});
