---
title: "Thingport 1.11.0: Backups built in, and a much faster Thingport"
description: "Thingport 1.11.0 backs up your whole library, every night if you like, to your server, Google Drive or an S3 bucket, and restores it in a click. It's much faster to open, shares a model with anyone through a link, finds and merges duplicate models, and publishes to fourteen sites."
pubDate: 2026-12-30
tags: ["release", "backups", "performance", "share-links", "publishing", "self-hosting"]
---

You've spent months building your library. The models, the collections, the notes on what printed well and what didn't.
What happens to it when a disk dies?

**You get it back.** Thingport 1.11.0 backs itself up: every model, picture, account and setting, every night if you
like, to your server, your Google Drive or an S3 bucket. And if the day comes, one click restores it all.

It's also the fastest Thingport yet. And you can:

- **Send a model to anyone** with a share link, no account needed.
- **Find duplicate models**, and merge them into the one you keep.
- **Publish to four more sites**: MyMiniFactory, Cults3D, YouMagine and Redpah make it fourteen.
- **See an author who's on several sites** as one person, on one page.
- **Tell the AI how to improve descriptions**, down to the language.

## Backups, built in

Open **Administration → Backups**, and it's two choices: make one backup file to download now, or let Thingport back
itself up every day or week.

![A week of backups, kept on the server, in Google Drive and in Cloudflare R2, each a click from being restored](../../../../release-notes/screenshots/1.11.0-backups.webp)

- **Somewhere else, too.** Each backup can be copied to your Google Drive, or to an S3 bucket at Amazon, Cloudflare R2,
  Backblaze B2 or a server of your own. Lock the copies with a password if you like.
- **Small.** After the first one, a backup copies only what's new or changed, so a week of them takes little more room
  than one. Each is still complete on its own.
- **Out of the way.** People keep working while a backup is made.
- **Back in a click.** **Restore** takes everything back to that moment, and offers to back up what you have now first.
  Moving to a new server? Bring the file along, or connect the same bucket, and restore there.

Backups are off until an admin turns them on, so take five minutes for it today. [Back up
Thingport](/docs/guides/backups/) takes you through it, Google Drive included.

## A much faster Thingport

Opening Thingport used to fetch all of it: every page, all nine languages, even the code editor. Now it fetches what
the page you're on needs, and compresses it on the way.

| Code sent when you open | Before | Now     |
| ----------------------- | ------ | ------- |
| The dashboard           | 9.9 MB | 0.9 MB  |
| The Models page         | 9.9 MB | 1.05 MB |
| A model's page          | 9.9 MB | 1.06 MB |

You'll feel it most on a phone, or away from home on a slow connection.

Big libraries get their share as well. Thingport used to read the whole library to show one page of it, and now reads
only that page. In our test with 5,000 models, listing 24 of them went from **1.3 seconds to under 0.05**. And checking
a page's pictures no longer makes everyone else on the server wait.

There's nothing to turn on. Update, and it's faster.

## Send a model to anyone

A friend wants that bracket you printed, and doesn't have an account on your Thingport instance. Now they don't need
one. Pick **Share link…** in the model's **⋮** menu, copy the link and send it.

![Share link: what people can do, and for how long](../../../../release-notes/screenshots/1.11.0-share-link.webp)

They get a page with that one model: its pictures, description, licence and 3D preview, and a button to download it.
Nothing else in your library can be reached from it.

![What they see: one model, ready to download, no account needed](../../../../release-notes/screenshots/1.11.0-shared-page.webp)

You choose whether the link allows downloads or only viewing, and whether it lasts 7 days, 30 days or for good. Change
your mind, and **Shared links** in the avatar menu deletes it. Share links are off until an admin turns them on under
**Administration → Social**. More in [Share links](/docs/features/share-links/).

## Find duplicate models, and merge them

You imported it from MakerWorld in spring, and again from Printables in autumn. Then there's the copy you uploaded
yourself, called `keychain_final_v2`.

Thingport now spots them by the files themselves, whatever the models are called. A badge on the model's page says how
many more you have, and opens **Merge duplicates**: pick the one to keep, and the others' tags, collections and print
history move into it, with any files it lacks.

![Merge duplicates: one keychain kept, two copies on their way out](../../../../release-notes/screenshots/1.11.0-duplicates.webp)

To clear out the whole library, open **Manage categories & folders** on the Models page and choose **Duplicates**. Two
models only look alike? **Not duplicates** remembers it. More in [Duplicate models](/docs/features/duplicates/).

## Publish to fourteen sites

The **Publish to…** feature gains four sites: **MyMiniFactory**, **Cults3D**, **YouMagine** and **Redpah**. That makes
fourteen places to send a model of your own, to one of them or to several at once, with its details entered once.

![Publish to several sites: fourteen to pick from, the details entered once](../../../../release-notes/screenshots/1.11.0-publish.webp)

Publishing also got steadier on Printables, Creality Cloud and MakerOnline, and a model waiting for one site's review no
longer holds up the next. What each site takes is in [Publishing](/docs/features/publishing/).

## One author, one page

Plenty of designers are on more than one site, and Thingport counted them as a different person on each. Now an admin can
join them: all their models are on one page, under one name, with each site a click away.

![fifindr's models from MakerWorld and Printables, on one page](../../../../release-notes/screenshots/1.11.0-author-sites.webp)

When an author's page on one site links to the other, Thingport asks whether they're the same person. It never joins
anyone by itself. More in [Author pages](/docs/features/authors/#one-author-on-several-sites).

And when a model is kept up to date on another site than the one you got it from, make that one its **main source**:
right-click the site's badge on the model's page and choose **Make main source**.

## AI that listens

Improved descriptions used to translate into English, whatever you speak. Now you pick the language, and the ones to
leave alone. Choose what counts as self-promotion, whether to write long or short, and add instructions of your own.

![Improved descriptions: a switch for each thing the AI may do, with its choices under it](../../../../release-notes/screenshots/1.11.0-ai-descriptions.webp)

There's also a new kind of AI for categorization. **Decision models**, such as TypeSafe's Jev, pick from your categories
instead of writing text, so they're fast and cheap. For now they suggest, and you accept.

**Using OpenAI?** Its newer models, such as `gpt-6-luna`, now work, in Studio's assistant too. If yours is `gpt-4o` or
`gpt-4.1`, switch before **14 January 2027**, when OpenAI turns them off. More in [the AI guide](/docs/guides/ai/).

## Also new

- **Easier to install on a NAS**: from the [TrueNAS](/docs/install/truenas/) community app catalog, from
  [Unraid](/docs/install/unraid/)'s Community Applications, and with a new guide for
  [Synology](/docs/install/synology/)'s Container Manager.
- The **Printed** button fills up layer by layer when you mark a model printed, and Thingport's logo catches each import
  that lands.
- Packages with known security problems are updated across Thingport, and links with session tokens stay out of the web
  server's log.
- The Thingport Bridge desktop helper is built with an up-to-date Go, and now needs macOS 13 or newer.

## Fixes

- Importing a MakerWorld collection with the Thingport Grab extension carries on past a model that can only be printed
  through Bambu Handy, and tells you which ones it left out.
- Publishing to Printables works with capital letters in tags, and for models that need no approval.
- Publishing to Creality Cloud waits for its review instead of calling it turned down, and MakerOnline's passing errors
  are tried again.
- Searching Explore finds models on connected instances that were shared with you in a collection.
- Deleting a model from a collection, tag, author or search page no longer makes the next page skip one.

## Thank you

**[pangramm](https://github.com/pangramm)** wrote six of the changes in this release. Four make publishing work where it
failed: Creality Cloud's reviews, Printables' tags, models Printables needs no approval for, and MakerOnline's passing
errors. One keeps a slow review from holding up the next model. And one cut the wait for our own tests to about a third,
so everything after it reached you sooner. Thank you!

And thanks to everyone whose reports and requests shaped 1.11.0:

- [souldessin](https://github.com/souldessin) asked for backups in a single file: they're here, with a schedule, Google
  Drive and S3.
- [tecbeat](https://github.com/tecbeat) asked for public share links: models have them now.
- [DarkCeltic](https://github.com/DarkCeltic) asked for one author on many sites: authors can be joined, and a model can
  change its main source.
- [joriswill](https://github.com/joriswill) asked for descriptions in each reader's own language, beside the original.
  This release takes the first step: you pick the language, and the ones to leave alone.
- [leorochasantos](https://github.com/leorochasantos) asked for decision models for AI categorization.
- [killervette42](https://github.com/killervette42) reported that OpenAI's newer models couldn't be saved.
- [digitalmason42](https://github.com/digitalmason42) reported the MakerWorld collection import that stopped at one
  model.

Keep them coming: the [issues](https://github.com/Thingport/Thingport/issues) are where the next release starts.

## Get it

Pull the new images and restart, as in [Updating](/docs/install/#updating):

```bash
docker compose pull && docker compose up -d
```

Built from a checkout instead? Pull the code and build the images again:

```bash
git pull && docker compose up -d --build
```

The Thingport Grab extension updates itself through your browser's extension store. Then open **Administration →
Backups**, and let tonight's be the first.
