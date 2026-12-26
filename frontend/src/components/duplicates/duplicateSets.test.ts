import { describe, expect, it } from "vitest";
import type { DuplicateModel } from "../../api/prints";
import { bestToKeep, matchToKept, mergeOutcome, setOutcome, strongMatches, tellOnce } from "./duplicateSets";

const model = (id: string, keys: (string | null)[], over: Partial<DuplicateModel> = {}): DuplicateModel => ({
  id,
  name: id,
  source_provider: null,
  thumb_url: null,
  files: keys.map((key, index) => ({ name: `${id}-${index}.stl`, key, size: 10 })),
  supporting_files: 0,
  prepared_print: false,
  pages: over.source_provider ? [{ provider: over.source_provider, id }] : [],
  pictures: 0,
  print_count: 0,
  has_share_link: false,
  created_at: "2026-01-01T00:00:00.000Z",
  match: null,
  ...over,
});

describe("strongMatches", () => {
  it("leaves out the models that share only some files", () => {
    const found = [
      model("a", ["x"], { match: "same" }),
      model("b", ["x", "y"], { match: "contains" }),
      model("c", ["x", "z"], { match: "partial" }),
    ];
    expect(strongMatches(found).map((one) => one.id)).toEqual(["a", "b"]);
  });
});

describe("bestToKeep", () => {
  it("prefers an imported model, then the fullest, then the most printed, then the oldest", () => {
    const upload = model("upload", ["x", "y", "z"], { pictures: 9, print_count: 5 });
    const imported = model("imported", ["x"], { source_provider: "printables" });
    expect(bestToKeep([upload, imported])?.id).toBe("imported");

    const fuller = model("fuller", ["x", "y"], { pictures: 2 });
    expect(bestToKeep([model("thin", ["x"]), fuller])?.id).toBe("fuller");

    const printed = model("printed", ["x"], { print_count: 2 });
    expect(bestToKeep([model("unprinted", ["x"]), printed])?.id).toBe("printed");

    const older = model("older", ["x"], { created_at: "2025-01-01T00:00:00.000Z" });
    expect(bestToKeep([model("newer", ["x"]), older])?.id).toBe("older");
  });

  it("has nothing to pick from an empty list", () => {
    expect(bestToKeep([])).toBeUndefined();
  });
});

describe("matchToKept", () => {
  const kept = model("kept", ["x", "y"]);

  it("tells the same files, a model inside the other, and a part in common", () => {
    expect(matchToKept(kept, model("o", ["y", "x"]))).toEqual({ match: "same", identical: 2, onlyHere: 0 });
    expect(matchToKept(kept, model("o", ["x"]))).toEqual({ match: "contains", identical: 1, onlyHere: 0 });
    expect(matchToKept(kept, model("o", ["x", "y", "z"]))).toEqual({ match: "contains", identical: 2, onlyHere: 1 });
    expect(matchToKept(kept, model("o", ["x", "z"]))).toEqual({ match: "partial", identical: 1, onlyHere: 1 });
  });

  it("shares nothing with a model that only another duplicate ties to it", () => {
    expect(matchToKept(kept, model("o", ["z"]))).toEqual({ match: null, identical: 0, onlyHere: 1 });
  });

  it("never takes a file that wasn't read for a copy", () => {
    expect(matchToKept(model("kept", [null]), model("o", [null]))).toEqual({ match: null, identical: 0, onlyHere: 1 });
  });
});

describe("mergeOutcome", () => {
  const kept = model("kept", ["x", "y"], { source_provider: "makerworld" });
  const others = [
    model("a", ["x", "y"], { source_provider: "printables", pictures: 4, has_share_link: true }),
    model("b", ["x", "z"], { source_provider: "makerworld", supporting_files: 1 }),
    model("c", ["z"], { source_provider: "printables" }),
  ];

  it("brings each file the kept model lacks once, and removes the rest", () => {
    const outcome = mergeOutcome(kept, others, { files: true, pictures: false });
    expect(outcome.newFiles).toBe(1);
    expect(outcome.removedFiles).toBe(4);
    expect(outcome.freed).toBe(40);
    expect(outcome.pictures).toBe(4);
    expect(outcome.supporting).toBe(true);
  });

  it("removes every file of the others when none is brought", () => {
    const outcome = mergeOutcome(kept, others, { files: false, pictures: false });
    expect(outcome.newFiles).toBe(1);
    expect(outcome.removedFiles).toBe(5);
    expect(outcome.freed).toBe(50);
  });

  it("links to the others' sites once each, the kept model's own among them", () => {
    const { linkProviders } = mergeOutcome(kept, others, { files: true, pictures: true });
    expect(linkProviders).toEqual(["printables", "makerworld"]);
  });

  it("tells of the others' links too, but not of a page the kept model has already", () => {
    const own = model("kept", ["x"], { pages: [{ provider: "printables", id: "1" }] });
    const upload = model("a", ["x"], {
      pages: [
        { provider: "printables", id: "1" },
        { provider: "thingiverse", id: "2" },
      ],
    });
    expect(mergeOutcome(own, [upload], { files: true, pictures: false }).linkProviders).toEqual(["thingiverse"]);
  });

  it("asks about the files when all the others have to bring is a prepared print", () => {
    const own = model("kept", ["x"]);
    const printed = model("a", ["x"], { prepared_print: true });
    const outcome = mergeOutcome(own, [printed], { files: true, pictures: false });
    expect([outcome.newFiles, outcome.supporting]).toEqual([0, true]);
    expect(mergeOutcome(own, [model("b", ["x"])], { files: true, pictures: false }).supporting).toBe(false);
  });

  it("names the models whose share link stops working", () => {
    const { shared } = mergeOutcome(kept, others, { files: true, pictures: true });
    expect(shared.map((one) => one.id)).toEqual(["a"]);
  });
});

describe("setOutcome", () => {
  it("keeps the best of the sure matches and counts what merging them into it frees", () => {
    const first = model("first", ["x"]);
    const imported = model("imported", ["x"], { match: "same", source_provider: "printables" });
    const fuller = model("fuller", ["x", "y"], { match: "contains" });
    const { kept, freed } = setOutcome({ model: first, duplicates: [imported, fuller] });
    expect(kept.id).toBe("imported");
    // Both copies of x go; y comes along.
    expect(freed).toBe(20);
  });

  it("frees nothing when the others only share some files: they wait for a tick", () => {
    const first = model("first", ["x", "y"]);
    const other = model("other", ["x", "z"], { match: "partial" });
    expect(setOutcome({ model: first, duplicates: [other] })).toEqual({ kept: first, freed: 0 });
  });
});

describe("tellOnce", () => {
  const storage = () => {
    const kept = new Map<string, string>();
    return {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    };
  };

  it("is true the first time for a model and false after", () => {
    const store = storage();
    expect(tellOnce("a", store)).toBe(true);
    expect(tellOnce("a", store)).toBe(false);
    expect(tellOnce("b", store)).toBe(true);
  });

  it("tells each time in a browser that keeps nothing", () => {
    const denied = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => undefined,
    };
    expect(tellOnce("a", denied)).toBe(true);
    expect(tellOnce("a", denied)).toBe(true);
  });

  it("starts over from a value it can't read", () => {
    const store = storage();
    store.setItem("thingport.duplicatesTold", "{");
    expect(tellOnce("a", store)).toBe(true);
    expect(tellOnce("a", store)).toBe(false);
  });
});
