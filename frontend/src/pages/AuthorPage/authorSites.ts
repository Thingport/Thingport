import type { AuthorMatch, AuthorPatch, AuthorSite } from "../../api/authors";

/** The editor's changes to which sites an author is on, kept until Save. `base` is what's stored, the shown one first. */
export type SitesDraft = { base: AuthorSite[]; joined: AuthorSite[]; separated: string[]; shown: string };

export const sitesDraft = (base: AuthorSite[], shown: string): SitesDraft => ({
  base,
  joined: [],
  separated: [],
  shown,
});

/** The author on each site as they'd be saved. */
export const draftSites = ({ base, joined, separated }: SitesDraft): AuthorSite[] => [
  ...base.filter((site) => !separated.includes(site.id)),
  ...joined,
];

/** With `site` joined: one separated in this draft is put back instead. */
export function joinSite(draft: SitesDraft, site: AuthorSite): SitesDraft {
  if (draftSites(draft).some((one) => one.id === site.id)) return draft;
  if (draft.base.some((one) => one.id === site.id)) {
    return { ...draft, separated: draft.separated.filter((id) => id !== site.id) };
  }
  return { ...draft, joined: [...draft.joined, site] };
}

/** Without the site; the one shown stays. */
export function separateSite(draft: SitesDraft, id: string): SitesDraft {
  if (id === draft.shown) return draft;
  if (draft.joined.some((site) => site.id === id)) {
    return { ...draft, joined: draft.joined.filter((site) => site.id !== id) };
  }
  return { ...draft, separated: [...draft.separated, id] };
}

/** Those separated in this draft whose name has `text`, to put back: the server still counts them as joined, so its
 *  search leaves them out. */
export function separatedMatches({ base, separated }: SitesDraft, text: string): AuthorMatch[] {
  const wanted = text.trim().replace(/^@/, "").toLowerCase();
  return base
    .filter((site) => separated.includes(site.id))
    .filter((site) => [site.name, site.handle].some((name) => (name ?? "").toLowerCase().includes(wanted)))
    .map((site) => ({ ...site, reason: null, providers: [site.provider] }));
}

/** What Save sends for them; undefined when they're as stored, or what's stored isn't known. */
export function sitesPatch(draft: SitesDraft): AuthorPatch["sites"] {
  if (!draft.base.length) return undefined;
  const change: NonNullable<AuthorPatch["sites"]> = {};
  if (draft.joined.length) change.join = draft.joined.map((site) => site.id);
  if (draft.separated.length) change.separate = draft.separated;
  if (draft.shown !== draft.base[0]?.id) change.shown = draft.shown;
  return Object.keys(change).length ? change : undefined;
}
