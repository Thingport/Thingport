# Duplicate models

The same design often ends up in a library more than once: imported from two sites, or uploaded and later imported.
Thingport spots these by the model files themselves, so it finds them whatever they're named, and merges them into the
one you keep.

Two of your models are duplicates when they hold at least one identical model file. Supporting files and pictures don't
count, since a licence text or a logo is in models with nothing else in common. Only your own models are compared with
each other, never with another person's, and a model a [tool](../guides/tools.md) made is left out.

## On a model's page

A model you have more than once shows a badge with the count next to **3D Preview**, and a note the first time you open
it. The badge counts the models that are surely the same design: one holds every file of the other. Models that only
share some files show in the lists below.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../frontend/src/assets/screenshots/dark/66_model_duplicates_badge.png">
  <img src="../../frontend/src/assets/screenshots/light/66_model_duplicates_badge.png" alt="A model's page with the duplicates badge beside 3D Preview, counting two more copies" width="100%">
</picture>

## Merge them

Choose the badge, or **Review** on a set in a list, to open **Merge duplicates**:

1. Click the model to keep. It keeps its name, description, category, licence and source. If it has
   no description, it takes another's.
2. Tick the ones to merge into it. The ones sure to be the same design are ticked already; one that shares only some
   files waits for your tick.
3. Under **Also bring over**, choose what comes along from the others.
4. Read what the merge does, then choose **Merge**.

| Switch                    | What it does                                                                           |
| ------------------------- | -------------------------------------------------------------------------------------- |
| **Files it doesn't have** | On by default: model files, supporting files and a prepared print it lacks come along  |
| **Their pictures**        | Off by default: the others' pictures are added, except ones the kept model already has |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../frontend/src/assets/screenshots/dark/67_model_duplicates_merge.png">
  <img src="../../frontend/src/assets/screenshots/light/67_model_duplicates_merge.png" alt="Merge duplicates: three copies of a model, the one to keep picked, what else comes along and what the merge will do" width="100%">
</picture>

What a merge does:

- The other models are deleted, with the files that are identical to the kept model's. Thingport reads both files again
  before it removes one, so with **Files it doesn't have** on, a file that changed on disk comes along instead. With it
  off, every file of theirs goes, changed or not.
- The sites the others came from become links on the kept model. Importing one of those pages again answers that it's
  already in your library, and adds nothing.
- Tags, collections, favourite and print history are combined.
- A [share link](share-links.md) of a model that goes stops working. The dialog names them first.

A merge can't be undone.

**Not duplicates** tells Thingport that the model you opened this from is a different design than the others. It isn't
offered as a duplicate of them again, though the others still are of each other if they match.

## All your duplicates

Open **Manage models** (the cog on the Models page) and choose **Duplicates**. Each set is a block: its models, what is
identical and what merging frees, with **Review** and **Not duplicates**, which here goes for every pair in the set. In
the dialog **Review** opens, **Not duplicates** is about the set's first model, the one it's named after.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../frontend/src/assets/screenshots/dark/68_models_duplicates_list.png">
  <img src="../../frontend/src/assets/screenshots/light/68_models_duplicates_list.png" alt="Manage models, Duplicates: two sets of duplicate models, each with its models, what is identical and what merging frees" width="100%">
</picture>

A model is in one set at a time. If it also matches a model of another set, it shows up again once that set is merged.

### Files stored before this feature

Thingport records what each model file holds as it's stored. Files stored before it did have no record yet, so the
list says how many haven't been checked. **Check again** reads them in the background: it only reads, changes no file,
and takes a while in a large library. You get a notification if it finds duplicates. Opening a model's page checks that
model's files on the way.

## For admins

**Administration → Storage → Browse files → Duplicates** lists every person's sets, each with its owner, and its
**Check again** reads everyone's files. **Review** merges a set the way its owner would, and the owner gets a
notification saying what was merged. Whether models aren't duplicates stays the owner's call.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../frontend/src/assets/screenshots/dark/69_admin_storage_duplicates.png">
  <img src="../../frontend/src/assets/screenshots/light/69_admin_storage_duplicates.png" alt="Browse files with Duplicates chosen: every person's sets of duplicate models, each with its owner" width="100%">
</picture>

## With an AI assistant

Over [MCP](../guides/mcp.md), `find_duplicate_models` lists the sets, `merge_duplicate_models` merges one and
`dismiss_duplicate_models` marks models as different designs.

## What it doesn't find

Two files that print the same shape but differ by a byte, such as a model exported again or sliced again, aren't
identical files, so they aren't offered as duplicates.
