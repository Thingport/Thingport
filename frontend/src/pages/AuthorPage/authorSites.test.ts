import { describe, expect, it } from "vitest";
import type { AuthorSite } from "../../api/authors";
import { draftSites, joinSite, separateSite, sitesDraft, sitesPatch } from "./authorSites";

const site = (id: string) => ({ id, provider: id.split(":")[0] }) as AuthorSite;
const [a, b, c] = [site("makerworld:1"), site("printables:2"), site("thingiverse:3")];
const stored = sitesDraft([a, b], a.id);

describe("an author's sites in the editor", () => {
  it("has nothing to save until something changes, or once it's changed back", () => {
    expect(sitesPatch(stored)).toBeUndefined();
    expect(sitesPatch(separateSite(joinSite(stored, c), c.id))).toBeUndefined();
    expect(sitesPatch(joinSite(separateSite(stored, b.id), b))).toBeUndefined();
  });

  it("sends who joins, who goes and who's shown", () => {
    const draft = { ...separateSite(joinSite(stored, c), b.id), shown: c.id };
    expect(draftSites(draft)).toEqual([a, c]);
    expect(sitesPatch(draft)).toEqual({ join: [c.id], separate: [b.id], shown: c.id });
  });

  it("can separate the one shown before once another is, but never the one shown", () => {
    expect(separateSite(stored, a.id)).toBe(stored);
    expect(sitesPatch(separateSite({ ...stored, shown: b.id }, a.id))).toEqual({ separate: [a.id], shown: b.id });
  });

  it("joins nobody twice", () => {
    expect(joinSite(stored, b)).toBe(stored);
  });
});
