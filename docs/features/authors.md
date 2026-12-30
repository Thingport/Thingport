# Author pages

Every imported model keeps its author, and every author gets a page in Thingport.

- **Author page:** their cover picture, avatar and details, a link to their profile on the source site, and every
  model of theirs you've saved.
- **Hover card:** hover an author's name anywhere to see a preview, without leaving the page.
- **Top authors** on the [dashboard](dashboard.md) shows whose models you keep most.

## Fix an author's details

An author's name, bio and links come from the site their models were imported from, and can be wrong, out of date or
missing. An admin can correct them: **Edit author** in the **⋮** menu of the author page's header opens a dialog with
the name, the bio and up to five links, such as their shop or portfolio. An author is shared by everyone on the
instance, so only admins see the menu.

Later imports of the author's models leave the fields you changed alone and keep updating the rest, so fixing the bio
doesn't stop their name from following the site. A renamed author still matches their models, and the `LICENSE.txt`
files beside those models are written again with the new name. The link to their page on the site stays as imports
set it.

## One author on several sites

Many authors publish on more than one site, often under different names. An admin can join them, so all their models are
on one page under one name:

- **From a suggestion:** when an author's page on their site links to another author you have models from, their page
  here asks whether they're the same person. **Join** them, or say **No** and it isn't suggested again.
- **From the editor:** **Edit author** has a **Sites** part. **Add another site's author** lists authors who look like
  the same person first, and finds any other by name. **Show this one** picks whose name, picture, bio and links are
  shown, and **✕** separates a site again. Nothing changes until you save.

Thingport never joins authors by itself. Once joined:

- The author's page lists each site with the name they use there and how many of your models came from it. Click a site
  to see only its models; the arrow opens their page on it.
- They count as one author on model cards, in the hover card and in **Top authors**.
- Imports keep updating each site's own details, and separating a site puts it back as it was.
- `LICENSE.txt` and folders named after the author keep the name used on the site each model came from, as that's the
  name its licence credits.
- **It's me!** on one site counts for all of them. Two authors that different people said they are can't be joined.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../frontend/src/assets/screenshots/dark/73_author_sites.png">
  <img src="../../frontend/src/assets/screenshots/light/73_author_sites.png" alt="An author's page listing the two sites they're on, MakerWorld and Printables, with the models from both beside it" width="100%">
</picture>

## Your own designs

If you publish models yourself, open your author page and choose **It's me!**. Your designs then show up under
**My models** in the user menu, next to the models you uploaded, and your [profile](profile-and-activity.md) picks up
the author's bio and cover picture if you haven't set your own.

## Missing authors

An import sometimes can't fetch the author at the time, and the model shows only a name. **Fetch missing details** on
the model page tries again, and the next import of anything by that author links every such model of theirs to them.
