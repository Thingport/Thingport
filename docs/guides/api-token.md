# Connect other apps with an API token

An API token lets another app, script or dashboard read your Thingport library as you, without your password. Over the
REST API it can't change anything: it only reads. It changes your library only through the MCP tools you allow it (see
[Connect an AI assistant](#connect-an-ai-assistant)).

You can have up to 50 tokens, each with its own name, permissions and expiry. Make one per app: you can then see which
is in use, and revoke one without touching the others. A token sees what you see: your own library and, while an admin
has social features on, the collections and models other users made public, under the Collections permission.

## Generate a token

1. Open the user menu (your avatar, top right) and choose **Profile**.
2. Next to **Tokens and connected apps**, click **New token** (or **Manage**, then **New token**).
3. **What is it for?** Pick one. It only chooses the permissions to start with.

   | Choice               | Starts with                                                           |
   | -------------------- | --------------------------------------------------------------------- |
   | **Dashboard**        | Search, Models, Dashboard, Activity, Collections, Tags, Images        |
   | **AI assistant**     | Search, Models, Collections, Images, Model files, and **MCP tools**   |
   | **Add-in or script** | Search, Models, Collections, Images, Model files                      |
   | **Something else**   | Nothing. A token needs at least one permission before you can make it |

4. Give it a name, choose when it expires (7, 30 or 90 days, 1 year or **Never**; 90 days to start with) and change the
   permissions if you like. Click **Create token**.
5. Copy the token straight away. It's shown only once, and Thingport keeps only a fingerprint of it, so it can't show
   it to you again. With **MCP tools** on, the command that connects Claude Code is there too, filled in.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../frontend/src/assets/screenshots/dark/14_profile.png">
  <img src="../../frontend/src/assets/screenshots/light/14_profile.png" alt="The profile page, with the Tokens and connected apps row under the email and password" width="100%">
</picture>

The token starts with `tp_`.

## Manage your tokens

The **Tokens and connected apps** row says how many tokens and Thingport Grab browsers you have, when one was last used,
and warns you when a token expires within a week. **Manage** lists them all; pick one to see its details.

For a token, that's when it was last used and created, when it expires, its last four characters and what it may do.
You can rename it, and **Change expiry**, which counts from today and brings an expired token back.

A browser connected with [Thingport Grab](../../extension/README.md) shows when it was connected and last used. You can
rename it or **Disconnect** it. Grab signs in as you, so there are no permissions to choose.

Tokens made before you could have several carry on working, listed as "API token", with their permissions and no expiry.

## Use the token

Send the token in the `Authorization` header of each request, as a bearer token. The API is at `/api` on the same
address you open Thingport at:

```bash
curl -H "Authorization: Bearer tp_your_token_here" https://thingport.example.com/api/dashboard/summary
```

That returns your library stats as JSON: how many models, collections, authors and categories you have, plus your most
viewed, most printed and most recently added models. Searching works the same way:

```bash
curl -H "Authorization: Bearer tp_your_token_here" "https://thingport.example.com/api/search?q=benchy"
```

The token works only in the header. Putting it in the address as `?token=...` is refused, because addresses end up in
browser history and proxy logs.

## Choose what the token can read

You pick the permissions when you make a token. To change them later, open it under **Manage** and, under
**Permissions → REST API**, set each kind of data to **Allow** or **Deny**. **Chats** and **Everything else** are never
on until you add them.

| Permission      | What it reads                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Search          | `/api/search`                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Models          | `/api/prints`, the sites they came from, the files check, your sets of duplicates, `/api/print/{id}`, its print quality report and duplicates, print profiles, licence and print records, the printers and filaments of your latest records, and `/api/licenses`                                                                                                                                                                           |
| Dashboard       | `/api/dashboard/...`: library totals, most viewed, printed and recently added, top authors, the featured model, and the weather, feeds, monitors and trending models its widgets show                                                                                                                                                                                                                                                      |
| Activity        | `/api/activity`, `/api/activity/feed`, `/api/me/achievements` and the summary of your year                                                                                                                                                                                                                                                                                                                                                 |
| Collections     | `/api/collections`, `/api/collection/{id}`, a model's collections, your bookmarks and Explore (`/api/explore`, searching it at `/api/explore/search`, with a user's page, their public collections and models, the collections shared with you at `/api/explore/shared`, and partners' people, models, collections and pictures under `/api/explore/elsewhere`), and who your collections are shared with (`/api/collection/{id}/sharing`) |
| Chats           | `/api/chats`, a chat and its messages, the unread count, finding people and partners' public rooms. Off until you allow it                                                                                                                                                                                                                                                                                                                 |
| Tags            | `/api/tags`, `/api/tags/summary` and your bookmarked tags                                                                                                                                                                                                                                                                                                                                                                                  |
| Categories      | `/api/categories`                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Authors         | `/api/author/{id}` and the author profiles linked to you                                                                                                                                                                                                                                                                                                                                                                                   |
| Images          | Thumbnails, renders, preview pictures, print profiles' plate pictures, description images and tag mosaics                                                                                                                                                                                                                                                                                                                                  |
| Model files     | Model files and 3D previews (`.glb`), supporting files, the sliced print, a category as a ZIP, and partners' models' files under `/api/explore/elsewhere`                                                                                                                                                                                                                                                                                  |
| Imports         | `/api/import/queue`, the progress of your imports, and the ones waiting for Thingport Grab                                                                                                                                                                                                                                                                                                                                                 |
| Everything else | Any other read: your settings, notifications, AI suggestions and so on                                                                                                                                                                                                                                                                                                                                                                     |

Changes apply straight away, without a new token. A request the token isn't allowed is refused with `403` and a
`scope` field naming the permission it needs. A search widget, for example, needs only **Search**, plus **Images** if
it shows thumbnails.

## Connect an AI assistant

A token also connects an AI assistant to your library over MCP. Turn **MCP tools** on when you make it: that allows
the tools that read, and `save_widget`, `save_tool` and `upload_icon`. The others that change your library, such as
importing a model, stay off until you turn them on under **Permissions → MCP** in the token's details. A token that
could add files to a model when `set_model_file_role` arrived got it too, since making a sliced file the model's print
moved there from adding files. See [Connect an AI assistant with MCP](mcp.md).

## What a token can and can't do

- **Read:** anything you can see in Thingport yourself, such as models, collections, tags, search, the dashboard and
  your activity, less whatever you deny it under [Permissions](#choose-what-the-token-can-read).
- **Not write over the REST API:** any request that would add, change or delete something is refused with
  `403 API tokens are read-only`. Only the [MCP tools](mcp.md) you allow can change your library, and the ones that
  delete or overwrite models, pictures or files stay off until you turn them on.
- **Not manage itself:** a token can't be used to make, change or revoke a token, or to sign in, so a leaked token
  can't be turned into anything more.
- **Not read or make [share links](../features/share-links.md):** each one opens a model to anyone, so they stay yours to
  handle in the app.
- **Not reach administration:** even an admin's token can't open the admin pages or settings, which hold instance
  secrets such as email and Thingiverse credentials.

## Replace or revoke a token

Open the token under **Manage**:

- **Replace** gives it a new secret. The old one stops working at once, so update the app that used it. Its name,
  permissions and expiry stay. An expired token needs its expiry changed first.
- **Revoke** removes it. Only what uses that token loses access.

Do either if a token might have leaked. An expired token is refused with `401`, saying it has expired, and stays listed,
marked **Expired**, until you revoke it. Creating, replacing and revoking tokens, and changing their permissions or
expiry, are recorded in the admin logs.

Treat a token like a password: anyone who has it can read whatever it may, and use any MCP tool you turned on.
