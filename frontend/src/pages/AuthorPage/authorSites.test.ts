import { describe, expect, it } from "vitest";
import type { AuthorSite } from "../../api/authors";
import { draftSites, joinSite, separatedMatches, separateSite, sitesDraft, sitesPatch } from "./authorSites";

const site = (id: string): AuthorSite => ({
  id,
  provider: id.split(":")[0],
  name: id,
  handle: null,
  bio: null,
  bio_translated: null,
  links: [],
  profile_url: null,
  avatar_url: null,
  model_count: 0,
});
const [a, b, c] = [site("makerworld:1"), site("printables:2"), site("thingiverse:3")];
const stored = sitesDraft([a, b], a.id);

describe("an author's sites in the editor", () => {
  it("has nothing to save until something changes, or once it's changed back", () => {
    expect(sitesPatch(stored)).toBeUndefined();
    expect(sitesPatch(separateSite(joinSite(stored, c), c.id))).toBeUndefined();
    expect(sitesPatch(joinSite(separateSite(stored, b.id), b))).toBeUndefined();
  });

  it("has nothing to save while their sites aren't read yet", () => {
    expect(sitesPatch(sitesDraft([], a.id))).toBeUndefined();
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

  it("finds one separated in the draft again, to put back", () => {
    const draft = separateSite(stored, b.id);
    expect(separatedMatches(stored, "")).toEqual([]);
    expect(separatedMatches(draft, "nobody")).toEqual([]);
    const [match] = separatedMatches(draft, " PRINTABLES ");
    expect(match.id).toBe(b.id);
    expect(sitesPatch(joinSite(draft, match))).toBeUndefined();
  });

  it("joins nobody twice", () => {
    expect(joinSite(stored, b)).toBe(stored);
  });
});
