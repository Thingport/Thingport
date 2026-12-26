<div align="center">
<img src="icon.png" alt="Thingport" width="96">
</div>

# Running Thingport on Synology

Thingport runs on a Synology NAS as a project in **Container Manager**, Synology's own Docker app. You make three folders,
paste in one file and start it. There are no passwords or secrets to make up: Thingport runs its own database and makes
its own sign-in secret.

You need DSM 7.2 or later, and a model that Container Manager is available for: search for it in **Package Center**. If
it isn't there, your model can't run it.

> **Already running Thingport in Container Manager with another compose file?** Stay on it: it keeps getting updates, and
> the file here starts with an empty library. If it keeps its data in Docker volumes, as the standard
> `docker-compose.yml` does, **don't use Clean or Delete** on that project. Clean removes the project's volumes, and with
> them your library.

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

Can't reach it? If the DSM firewall is on (**Control Panel** → **Security** → **Firewall**), allow port 8580.

### 5. Check it

Open **Administration → Overview → System Health** and click **Run full test**. Everything marked Required or
Recommended should be green; anything that isn't means part of Thingport won't work until it's fixed. See
[System Health](../../guides/system-health.md).

## Update

The file follows the tag `1`, the newest 1.x version, so Thingport 2 never arrives by surprise.

1. In **Container Manager** → **Image**, select `ghcr.io/thingport/thingport`.
2. Click **Action** → **Update**, or **Update available** beside its tag, and confirm.

If no update is offered but Thingport's **Update Checker** shows a newer version, fetch it by hand:

1. In **Project**, select `thingport` and click **Action** → **Stop**, then **Action** → **Clean**. With the file on this
   page that's safe: your library is in the `data` and `storage` folders, which Clean leaves alone.
2. In **Image**, delete `ghcr.io/thingport/thingport` if it's still listed.
3. Back in **Project**, click **Action** → **Build**, then **Action** → **Start**.

To stay on one version, change the end of the `image` line to an exact one, e.g. `ghcr.io/thingport/thingport:1.10.1`,
under the project's **YAML Configurations**.

## Back up

Use Thingport's own [backups](../../guides/backups.md): they're safe to make while it's running. Best keep them on
another volume, or have Hyper Backup copy them off the NAS.

To copy the `docker/thingport` folder itself, stop the project first: a copy of a running database may not open again.

## More folders

For the [consume folder](../../guides/consume-folder.md) or a backups folder of its own, make the folder in File Station
first. Then open the project's **YAML Configurations**, remove the `#` in front of its line and deploy the project again.
A path starting with `./` is inside `docker/thingport`. For another shared folder, use its full path, such as
`/volume1/3d-models/inbox:/app/consume`.

## Notes

- **File owner.** Thingport's files belong to user `1026` and group `100`: the first user made on a Synology NAS, and its
  `users` group. If Thingport can't write to a folder, set `PUID` and `PGID` to the folder's owner. To see your own
  numbers, turn on SSH in **Control Panel** → **Terminal & SNMP**, sign in and run `id`.
- **Another port.** Change `8580` in the file. DSM itself uses 80, 443, 5000 and 5001.
- **A domain name or HTTPS.** DSM has a reverse proxy, in **Control Panel** → **Login Portal** → **Advanced**. Point it at
  `http://localhost:8580`, and see [Behind a reverse proxy](../../guides/reverse-proxy.md) for what it has to let through.
- **Short of memory?** FlareSolverr runs a whole browser. You can remove it as the file describes, but imports from
  MakerWorld, Printables, Thingiverse, MyMiniFactory, Thangs and CGTrader then fail whenever they show a bot check.
- **Providers.** The sign-in, key or token each site needs works the same as on any other install: see
  [`docs/PROVIDER_SETUP.md`](../../PROVIDER_SETUP.md).
- **Something looks different on your NAS?** We tested the compose file, but not yet on a Synology NAS itself.
  [Tell us](https://github.com/Thingport/Thingport/issues) what you saw and we'll fix this page.

Thingport isn't made or endorsed by Synology.
