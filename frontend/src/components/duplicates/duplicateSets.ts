import type { DuplicateMatch, DuplicateModel } from "../../api/prints";

// What the merge dialog works out from a model's duplicates before anything is sent. The server reads the files again
// before it removes one, so these are what to expect, not a promise.

/** A model's files by content. A file that wasn't read is one no other model has. */
const contentOf = (model: DuplicateModel) =>
  model.files.map((file, index) => ({ ...file, content: file.key ?? `${model.id}:${index}` }));

/** How many of the page's model's duplicates are told on the page: the ones whose files it has all of, or that have
 *  all of its own. One sharing only some shows in lists. */
export const strongMatches = (duplicates: DuplicateModel[]) =>
  duplicates.filter((model) => model.match === "same" || model.match === "contains");

/** The model to keep unless the user picks another: an imported one, then the one with the most files and pictures,
 *  then the most printed, then the oldest. */
export function bestToKeep(models: DuplicateModel[]): DuplicateModel | undefined {
  const holds = (model: DuplicateModel) => model.files.length + model.supporting_files + model.pictures;
  return models.toSorted(
    (a, b) =>
      Number(Boolean(b.source_provider)) - Number(Boolean(a.source_provider)) ||
      holds(b) - holds(a) ||
      b.print_count - a.print_count ||
      a.created_at.localeCompare(b.created_at) ||
      a.id.localeCompare(b.id),
  )[0];
}

export type MatchToKept = {
  /** Null when they share no file. */
  match: DuplicateMatch | null;
  /** Its files the kept model has too. */
  identical: number;
  /** Its files the kept model lacks. */
  onlyHere: number;
};

/** How a model's files stand to the kept model's. */
export function matchToKept(kept: DuplicateModel, other: DuplicateModel): MatchToKept {
  const held = new Set(contentOf(kept).map((file) => file.content));
  const own = new Set(contentOf(other).map((file) => file.content));
  const identical = contentOf(other).filter((file) => held.has(file.content)).length;
  const shared = [...own].filter((content) => held.has(content)).length;
  const match: DuplicateMatch | null = !shared
    ? null
    : shared === own.size && shared === held.size
      ? "same"
      : shared === own.size || shared === held.size
        ? "contains"
        : "partial";
  return { match, identical, onlyHere: other.files.length - identical };
}

export type MergeOutcome = {
  /** The others' model files the kept model has no copy of, each once: what "Files it doesn't have" brings. */
  newFiles: number;
  /** The others' pictures: what "Their pictures" brings at most, as one it already has stays out. */
  pictures: number;
  /** Whether the others have supporting files or a prepared print, which come with the files when they differ. */
  supporting: boolean;
  /** The others' model files that go with them. */
  removedFiles: number;
  /** Their size, in bytes. */
  freed: number;
  /** The sites of the others' pages the kept model gets links to, each once: where they were imported from and what
   *  they link to, without the pages it has already. */
  linkProviders: string[];
  /** The others that have a share link, which stops working. */
  shared: DuplicateModel[];
};

/** What merging `others` into `kept` does, with the dialog's switches as they are. */
export function mergeOutcome(
  kept: DuplicateModel,
  others: DuplicateModel[],
  taking: { files: boolean; pictures: boolean },
): MergeOutcome {
  const held = new Set(contentOf(kept).map((file) => file.content));
  let newFiles = 0;
  let removedFiles = 0;
  let freed = 0;
  for (const file of others.flatMap(contentOf)) {
    if (held.has(file.content)) {
      removedFiles += 1;
      freed += file.size;
      continue;
    }
    held.add(file.content);
    newFiles += 1;
    if (!taking.files) {
      removedFiles += 1;
      freed += file.size;
    }
  }
  const page = ({ provider, id }: { provider: string; id: string }) => `${provider}\n${id}`;
  const known = new Set(kept.pages.map(page));
  const joining = others.flatMap((model) => model.pages).filter((link) => !known.has(page(link)));
  return {
    newFiles,
    pictures: others.reduce((sum, model) => sum + model.pictures, 0),
    supporting: others.some((model) => model.supporting_files > 0 || model.prepared_print),
    removedFiles,
    freed,
    linkProviders: [...new Set(joining.map((link) => link.provider))],
    shared: others.filter((model) => model.has_share_link),
  };
}

/** A set as its dialog opens on it: the model kept unless another is picked, and what merging the ones sure to be the
 *  same design into it frees. One sharing only some files isn't counted: it waits for a tick. */
export function setOutcome(set: { model: DuplicateModel; duplicates: DuplicateModel[] }): {
  kept: DuplicateModel;
  freed: number;
} {
  const sure = [set.model, ...strongMatches(set.duplicates)];
  const kept = bestToKeep(sure) ?? set.model;
  const others = sure.filter((model) => model !== kept);
  return { kept, freed: mergeOutcome(kept, others, { files: true, pictures: false }).freed };
}

const TOLD_KEY = "thingport.duplicatesTold";
/** Enough to cover the models someone opens between two cleanings of their browser. */
const TOLD_MAX = 300;

function readTold(storage: Pick<Storage, "getItem">): string[] {
  const kept = storage.getItem(TOLD_KEY);
  try {
    const value: unknown = JSON.parse(kept ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    // Not a list any more: it starts over.
    return [];
  }
}

/** Whether the toast about this model's duplicates has yet to show: true once per model and browser. A browser that
 *  keeps nothing is told each time. */
export function tellOnce(printId: string, storage?: Pick<Storage, "getItem" | "setItem">): boolean {
  try {
    // Inside the try: a browser that denies storage throws on reaching it.
    const store = storage ?? window.localStorage;
    const told = readTold(store);
    if (told.includes(printId)) return false;
    store.setItem(TOLD_KEY, JSON.stringify([...told, printId].slice(-TOLD_MAX)));
    return true;
  } catch {
    return true;
  }
}
