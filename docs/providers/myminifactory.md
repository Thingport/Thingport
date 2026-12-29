# <img src="../assets/providers/myminifactory.svg" alt="" width="36" height="36" align="absmiddle"> MyMiniFactory

A curated marketplace of free and paid 3D printable files, best known for tabletop miniatures. Thingport reads it with
an API key an admin sets once; each user's own sign-in adds the models they bought.

| At a glance    |                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Sign-in        | One API key for everyone, set by an admin; your own MyMiniFactory session for paid models, your own app for publishing |
| Thingport Grab | Optional -- connects your session for you                                                                              |
| FlareSolverr   | **Recommended** -- without it, imports fail whenever Cloudflare challenges the server                                  |
| Imports        | Free and bought models, public collections, [synced collections](../guides/synced-collections.md)                      |

## What comes in

- With the API key alone, free models, their details, collections and authors, for everyone. That includes a free
  model whose files are zip archives the designer uploaded, as its page's Download button offers them; with several,
  each archive's files come in a folder named after it.
- With your own session, the **paid models you bought**, and free ones whose files only download when signed in, from
  your MyMiniFactory library. Where MyMiniFactory has unpacked a model's archives, Thingport fetches just the model
  files from them, so RAR archives and very large zips are no problem.
- What its archives or library hold beside the model files -- instructions, renders, parts no slicer takes -- as
  [supporting files](../features/supporting-files.md), up to the
  [limit on a site's files](../features/storage.md#site-files-kept-per-model). An archive of a CAD file and no mesh is
  a model with no plates, standing on it; one with nothing a model can be made of, only a PDF say, says so rather than
  asking you to sign in. Getting a lost file back downloads the model again.
- A paid model you haven't bought can't be imported, and a collection's paid models are left out of its sync.

## Setup: the API key

Instance-wide and admin-configured (**Administration → Providers → MyMiniFactory API key**).

1. Sign in to MyMiniFactory, then go to
   [myminifactory.com/settings/developer](https://www.myminifactory.com/settings/developer).
2. Create an application. Its name doesn't matter.
3. Copy the application's **API key** -- not its client ID or client secret, which are for signing users in.
4. Save it under **Administration → Providers → MyMiniFactory API key**. Thingport checks it with MyMiniFactory first.

## Setup: your account

Per-user (**Configuration → Providers → MyMiniFactory**), only for paid and sign-in-only models.

### Easiest: Thingport Grab

With [Thingport Grab](../../extension/README.md) allowed on MyMiniFactory, opening a myminifactory.com page while
you're signed in connects your account. MyMiniFactory renews that session from time to time; the next page you open
sends the new one.

### Manual: copy it from your browser

1. Sign in at [myminifactory.com](https://www.myminifactory.com).
2. Open DevTools (`F12`, or `Cmd+Option+I` on macOS).
3. Chrome/Edge: **Application** tab > **Cookies** > `https://www.myminifactory.com`. Firefox: **Storage** tab >
   **Cookies**.
4. Copy the value of the cookie named `PHPSESSID`. (The whole `Cookie` request header works too.)
5. Double-click **MyMiniFactory** in **Configuration → Providers**, choose **Bought models**, paste it and click
   **Connect**.

It's your own login session -- don't share it. It expires once you sign out of MyMiniFactory, or after a while;
Thingport then says so, and opening MyMiniFactory with Grab connects it again.

## Setup: your own app, for publishing

[Publishing](../features/publishing.md) goes as you, through MyMiniFactory's upload API, which takes neither the API key
nor the session above: only a sign-in through an app. Each user registers one of their own, once:

1. Sign in to MyMiniFactory, go to
   [myminifactory.com/settings/developer](https://www.myminifactory.com/settings/developer) and create an application.
   Any name will do. Set its **Redirect URL** to exactly `https://www.myminifactory.com/`. MyMiniFactory emails you its
   **Client key** and **Client secret** ("You Have been Authorised to use the MyMiniFactory API"): the secret is shown
   nowhere else.
2. Double-click **MyMiniFactory** in **Configuration → Providers** and choose **Publish**. Paste the **Client key** and
   the **Client secret** from the email, and click **Next**.
3. Click **Allow on MyMiniFactory** and allow your app. MyMiniFactory then lands on its home page:
   - With [Thingport Grab](../../extension/README.md) paired with your Thingport instance and allowed on MyMiniFactory,
     that's it: Grab hands the sign-in to Thingport and closes the tab.
   - Without it, copy the whole address of that page (it has `code=…` in it) and paste it under **No Grab?** in the
     dialog, straight away: the code soon runs out.

Thingport keeps the sign-in and your app's secret, and renews the sign-in itself. **Disconnect** in the same dialog
forgets both.

What publishing does:

- It makes the object private, uploads its files and pictures, and only then, for **Public**, makes it public.
- MyMiniFactory's team checks a public object before it's out, which can take a couple of working days and goes better
  with a photo of a real print. Thingport waits, and links the model to its page once it's out. If they decline it, they
  tell you, not Thingport: **Stop** the run then.
- MyMiniFactory's API gives every object the same licence, **MyMiniFactory - Credit - Remix - Noncommercial**, so it's
  the only one offered. For another, such as a Creative Commons one, change it on the object's edit page there. A model
  from another site keeps its own licence, so it can't be published here, and MyMiniFactory can't be ticked together
  with sites that don't offer this one.
- MyMiniFactory's API doesn't make an object private again once it's public, or waiting to be: do that, or delete it,
  on MyMiniFactory.
- Its upload has no category: pick one on MyMiniFactory.

## Cloudflare

MyMiniFactory sits behind Cloudflare. Set up [FlareSolverr](../PROVIDER_SETUP.md#flaresolverr) so imports get through
when it challenges the server.

Configuring the URL under **Administration → Connections → FlareSolverr** enables this fallback. Requests try
the guarded direct connection first. On a 429 or Cloudflare challenge, the fallback sends
the API key (`key`) in the URL to the configured solver; ordinary credential rejections do not use it.
The solver and its logs may receive this secret. Use a private, isolated solver: its browser navigation and third-party
requests are outside Thingport's per-hop destination guard. Clearing the solver URL disables fallback for every provider and leaves direct requests active.
