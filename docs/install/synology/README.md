<div align="center">
<img src="icon.png" alt="Thingport" width="96">
</div>

# Running Thingport on Synology

Thingport runs on a Synology NAS as a project in **Container Manager**, Synology's own Docker app. You make three folders,
paste in one file and start it. There are no passwords or secrets to make up: Thingport runs its own database and makes
its own sign-in secret.

> **Not tried on a Synology NAS yet.** We've tested the compose file, and the steps follow Synology's own help pages. If
> something looks different on yours, [tell us](https://github.com/Thingport/Thingport/issues) and we'll fix this page.

You need DSM 7.2 or later, and a model that Container Manager is available for: search for it in **Package Center**. At
rest, Thingport and FlareSolverr use about 300 MB of memory, and more while they import. On a NAS with 1 GB or less, leave
[FlareSolverr](#flaresolverr) out.

> **Already running Thingport in Container Manager with another compose file?** Stay on it: the file here starts with an
> empty library. If yours keeps its data in Docker volumes, as the standard `docker-compose.yml` does, **don't use Clean
> or Delete** on that project. Clean removes the project's volumes, and with them your library. Update it
> [over SSH](#update-another-compose-file) instead. If it still has separate `backend` and `frontend` containers,
> [move to one container](../../guides/one-container.md#synology) before Thingport 2.0.0.

## Install

### 1. Install Container Manager

Open **Package Center**, search for **Container Manager** and click **Install**. It adds a shared folder called `docker`.

### 2. Make the folders

In **File Station**, open the `docker` shared folder and make a folder called `thingport`. Inside it, make two more:
`data` and `storage`.

```text
docker
└── thingport
    ├── data       the database and the sign-in secret
    └── storage    your models and their pictures
```

Make them before the next step: Container Manager doesn't start a project whose folders are missing.

### 3. Create the project

1. Open **Container Manager** → **Project** and click **Create**.
2. Fill in the general settings:

   | Setting      | What to set                                                                                             |
   | ------------ | ------------------------------------------------------------------------------------------------------- |
   | Project name | `thingport`                                                                                             |
   | Path         | The `docker/thingport` folder you made                                                                  |
   | Source       | Create a `docker-compose.yml`, and paste in [`docker-compose.yml`](docker-compose.yml) from this folder |

3. Skip the web portal: Thingport doesn't need it.
4. Check the summary, choose to start the project once it's created, and click **Done**.

It downloads about 600 MB, so the first start can take a few minutes.

### 4. Open it

Open `http://<your-nas-ip>:8580`. The first account you register becomes the admin account.

Can't reach it?

- Open **Container Manager** → **Container**, select Thingport's container and look at **Details** → **Log**. Lines that
  start with `thingport:` say what's wrong. "Couldn't write" means it has no [access to its folders](#folder-access).
- If the DSM firewall is on (**Control Panel** → **Security** → **Firewall**), allow port 8580.

### 5. Check it

Open **Administration → Overview → System Health** and click **Run full test**. Everything marked Required or
Recommended should be green; anything that isn't means part of Thingport won't work until it's fixed. See
[System Health](../../guides/system-health.md).

## Update

**Administration → Overview → Update Checker** in Thingport shows when there's a newer version. Container Manager may not:
it looks for updates to images tagged `latest`, and this file follows the tag `1`, the newest 1.x version, so that
Thingport 2 never arrives by surprise.

1. Make a [backup](#back-up).
2. In **Container Manager** → **Project**, select `thingport` and click **Action** → **Stop**, then **Action** →
   **Clean**. With the file on this page that's safe: your library is in the `data` and `storage` folders, which Clean
   leaves alone.
3. In **Image**, delete `ghcr.io/thingport/thingport` and `ghcr.io/flaresolverr/flaresolverr` if they're still listed.
4. Back in **Project**, click **Action** → **Build**, which downloads the newest ones, then **Action** → **Start**.

> **Don't use Delete.** Synology says it deletes "the data of this project", and we haven't checked whether that includes
> your folders.

### Update another compose file

For an install that keeps its data in Docker volumes. Turn on SSH in **Control Panel** → **Terminal & SNMP**, sign in, and
run these in the project's folder, with your project's own folder and name:

```bash
cd /volume1/docker/thingport
sudo docker compose -p thingport pull
sudo docker compose -p thingport up -d
```

The name after `-p` has to be the project's name in Container Manager. With another one, Docker starts a second, empty
Thingport.

## Change the file

For another port, a fixed version or more folders:

1. In **Project**, select `thingport` and click **Action** → **Stop**, then **Action** → **Clean**.
2. Open the project's **Details** → **YAML Configurations**, make the change and save it.
3. Click **Action** → **Build**, then **Action** → **Start**, if it isn't running yet.

To stay on one version, end the `image` line in an exact one, e.g. `ghcr.io/thingport/thingport:1.10.1`. Don't go back to an
older version than you've run: a newer one may have changed the database.

## Back up

Use Thingport's own [backups](../../guides/backups.md): they're safe to make while it's running. Automatic ones are off
until you turn them on. They're kept inside the `storage` folder, and lost with it, unless you give them
[a folder of their own](#more-folders), best on another volume.

To copy the `docker/thingport` folder itself, for example with Hyper Backup, stop the project first: a copy of a running
database may not open again.

## More folders

The file has a line ready for backups and one for the [consume folder](../../guides/consume-folder.md). Make the folder in
File Station, then [change the file](#change-the-file): remove the `#` in front of its line.

A path that starts with `./` is inside `docker/thingport`. For a folder somewhere else, use its full path, such as
`/volume1/3d-models/inbox:/app/consume`. File Station shows it under the folder's **Properties**.

**Give the consume folder an empty folder of its own.** Thingport moves everything out of it, so don't point it at a
library you want to keep where it is.

## FlareSolverr

FlareSolverr gets imports past the bot checks some model sites show, and runs a whole browser to do it. Without it, imports
from MakerWorld, Printables, Thingiverse, MyMiniFactory, Thangs and CGTrader fail whenever a check appears.

To leave it out, remove the lines the file names before you create the project. If Thingport has run already,
[change the file](#change-the-file), then also clear the address in **Administration** → **Connections** →
**FlareSolverr**.

## Folder access

Thingport's files belong to user `1026` and group `100`: usually the first user made on the NAS, and its `users` group. If
Thingport can't write to its folders:

1. Open **Control Panel** → **Shared Folder**, select `docker`, click **Edit** and open **Permissions**.
2. Give that user **Read/Write**, and restart the project.

For another user, set `PUID` and `PGID` in the file to that user's numbers. To see them, sign in over SSH and run
`id <username>`. A folder in another shared folder needs the same access there.

## Notes

- **Another port.** Change `8580` in the file. DSM itself uses 80, 443, 5000 and 5001.
- **A domain name or HTTPS.** DSM has a reverse proxy, in **Control Panel** → **Login Portal** → **Advanced**. Point it at
  `http://localhost:8580`, and raise its read and send timeouts to 300 seconds, as slow AI answers can take minutes. See
  [Behind a reverse proxy](../../guides/reverse-proxy.md) for what else it has to let through.
- **Providers.** The sign-in, key or token each site needs works the same as on any other install: see
  [`docs/PROVIDER_SETUP.md`](../../PROVIDER_SETUP.md).

Thingport isn't made or endorsed by Synology.
