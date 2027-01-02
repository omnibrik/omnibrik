# Install, back up and update

[Русская версия](README.ru.md)

Everything that puts the CRM on a server and changes its version lives here. For a company with its own server this is all it takes: there is no need to install Docker or Node separately. Do you work in Docker? Then you need the section [Docker and your own folder](#docker-and-your-own-folder).

## Install

You need a clean Ubuntu 24.04 with an x86_64 processor, at least 2 GB of memory and a domain that points to this server.

```sh
curl -fLO https://github.com/omnibrik/omnibrik-crm/releases/download/v1.4.0/crm-1.4.0.tar
tar -xf crm-1.4.0.tar install.sh
sudo bash install.sh crm-1.4.0.tar
sudo crm new main crm.example.com
sudo crm check
```

The first command downloads the release file, the second one takes the installer out of it. The installer checks the signature of the release, installs PostgreSQL 18, Caddy and a firewall, and puts the program in place. `crm new` creates the company and prints the login and a temporary password. `crm check` makes sure everything works: the address opens, the inner port is closed from outside, client addresses are detected correctly, backups are being made.

The installer and the `crm` command speak the language of the server: Russian if `LANG` or `LC_ALL` starts with `ru`, otherwise English. To choose another one, name it during installation: `sudo CRM_LANG=en bash install.sh crm-1.4.0.tar`. A new system is created in the same language; if you need a different one, add `--lang ru` to `crm new`.

Nothing protects `install.sh` itself until you run it. Take the release file from the place where its author published it, and compare the checksum: `sha256sum crm-1.4.0.tar`.

**Choose the address once.** Passkeys (Face ID, fingerprint) and AI agent connections are tied to it. You can change it (`crm set main --url …`), but the passkeys will have to be added again and the agents connected once more.

## Update

In the CRM: **Settings**, **Updates and backups**. It finds a new version on GitHub by itself. On the server, from a file: `sudo crm update main --file crm-1.5.0.tar`.

The order is the same either way:

1. Check the signature, the free space and whether this version can be updated to the new one.
2. Make a full backup: the database, the files, the encryption key.
3. Restore the backup into a temporary database, move it to the new version and compare: records, requests, balances, permissions, working processes.
4. Close the CRM with an “Updating” page and wait for the actions in progress.
5. Move the real database and compare everything again.
6. Open the CRM.

Nothing touches the working system before step four. After it, any error, including the server being switched off, brings back the previous version and the previous data. You can also go back later: `sudo crm back main`. What was done after the update then stays only in a backup, and the system tells you how many requests, records and transactions that is.

## Backups

They are made every night on their own and kept in `/var/backups/crm/<name>`. When to make them, how many to keep and whether to check each one by restoring it is decided in the CRM. A second place is a must: a broken disk takes the backup away together with the system.

```sh
sudo crm backup-to main /mnt/backup                  another disk
sudo crm backup-to main backup@203.0.113.5:/crm      another server, signed in with the SSH key of the root user
sudo crm backups main
sudo crm restore main 20270101-030000-daily
```

The second place does not lose anything together with the first one: a backup disappears there a week after it was deleted here (`--hold 30`: after 30 days). Give each server its own folder.

A backup also holds the key that encrypts the passwords of connected services. To keep it from going to the second place, add `--without-key` and save `/var/lib/crm/main/data/secret.key` separately: without it these passwords cannot be read.

## Docker and your own folder

There is no systemd there, so the program keeps the service itself: `node deploy/box.ts`. This is how both the container and `npm start` run. Backups, updates at the press of a button and going back are the same, and so is the order of an update.

- The `system` folder inside the data folder: `programs` holds the programs of versions, `state` the state of the service, `box.json` says which version is running.
- Backups: in Docker the `backups` folder next to `compose.yml`, without it `system/backups`. `CRM_BACKUPS` sets another place.
- A new image brings a version, and the service installs it with a backup and a rehearsal. If the button has installed a newer one, that one stays.
- The administrator cannot sign in: `docker compose exec crm node deploy/box-work.ts reset`.
- Without Docker you need `pg_dump` and `pg_restore` no older than the database itself. Without them the CRM works with no backups and no button.

In the container the service runs as `root`, and the CRM as `node`. In detail: [Docker on a server](../docs/en/docker.md).

## Several companies on one server

`sudo crm new shop shop.example.com`. Each has its own user, database, folder, memory limit and backups. One company cannot see another, even if it has been broken into.

To move a company to another server: `crm export main /root/main.tar.gz`, and there `crm new main crm.example.com --from /root/main.tar.gz`. Stop the old one after that, otherwise both will write to your clients.

All the commands: `sudo crm`.

## Bridges: WhatsApp, Telegram and Instagram with an ordinary number or account

A bridge is a separate program by other authors, under the AGPL-3.0 license: `mautrix-whatsapp` for WhatsApp, `mautrix-telegram` for Telegram and `mautrix-instagram` for Instagram. They are not part of the CRM: the server downloads them from the authors' page when you press “Install” on the “Channels” page. The connection is unofficial, and the number or the account may be restricted. The Instagram bridge signs in as if it were the Instagram app on a phone, and the rules of Instagram forbid that: the account may be blocked forever.

The version installed is not the newest one but a checked one: a signed list names it together with the size and the checksum of the file. If anything does not match, the program is not installed. A bridge has its own user, its own folder and a memory limit, it cannot see the company files or the database. It opens no ports. Bridges do not depend on each other: update, stop or remove one, and the others keep working.

```sh
sudo crm bridge main wa                        what is installed and is it working
sudo crm bridge main wa install                install
sudo crm bridge main wa update                 update: if the new version does not work, the previous one comes back
sudo crm bridge main wa stop                   turn off, the program and the number keys stay
sudo crm bridge main wa remove                 remove together with the number keys
sudo crm logs main wa                          the log: no names, numbers or texts in it
```

For Telegram write `tg` instead of `wa`, for Instagram `ig`.

- The server cannot reach GitHub: download the file from the authors' page yourself and name it, `crm bridge main wa install --file mautrix-whatsapp-amd64`. The checksum is verified anyway. The list of checked versions comes with the CRM, a newer one can be named the same way: `--list bridges.json`.
- Telegram needs application keys, api_id and api_hash: you get them once at my.telegram.org and enter them on the “Channels” page. Without them `crm bridge main tg install` refuses before it downloads anything. They never get into logs or backups in the open.
- Instagram needs no keys: a person enters the account name and the password on the “Channels” page. The password goes to Instagram and is not stored anywhere, not in the log either.
- Each bridge may take up to 400 MB of memory, usually it takes about 50, the Instagram bridge up to 90. When another bridge is already there, the command tells before the installation how much is free.
- The CRM crashed: the bridge is not restarted, it holds messages that are not delivered yet. If the CRM stays silent for more than 15 minutes, the bridge stops by itself and waits for it.
- Backups do not include the number and session keys. After moving to another server the number or the account is connected again. The Telegram application keys move together with the database.
- To allow official connections only: `crm set main --env CRM_MESSENGERS=official`. None at all: `off`. The bridge stops, its data stays.
- In Docker the bridge needs an image built with this version or later. In the folder with `compose.yml`: `git pull`, then `docker compose build --pull`, then `docker compose up -d`. A bridge has no memory limit there. It cannot be installed when the CRM runs from a folder: there is nothing there to separate somebody else's program from the CRM.

## The administrator cannot sign in

`sudo crm admin reset main`. The command prints a one-time password, removes the second step and closes the earlier sessions. The other administrators get a notification, and a line stays in the log.

## Where everything is

| Path | What is there |
|---|---|
| `/opt/crm/releases/1.4.0` | The program. It belongs to root and cannot change itself |
| `/opt/crm/sites/main` | A link to the version the company works with |
| `/etc/crm/main.json` | The settings of this instance. `crm set` changes them |
| `/var/lib/crm/main/data` | The company’s files and the encryption key |
| `/var/lib/crm/main/state` | The state of the update service. The CRM only reads it |
| `/var/backups/crm/main` | Backups |
| `/opt/crm/bridges/wa`, `/opt/crm/bridges/tg`, `/opt/crm/bridges/ig` | Bridge programs by version, with the license and a link to the source |
| `/var/lib/crm-bridge/main-wa`, `/var/lib/crm-bridge/main-tg`, `/var/lib/crm-bridge/main-ig` | Number and session keys and bridge settings. Only the bridge can read them |

The CRM has no right to install programs. It puts a request into a folder, and a separate service, `crm-tend@main`, running as root, checks the signature itself and does the work. So breaking into the CRM does not let anyone replace its program or delete the three latest backups.

## Release a new version

For the owner of the project.

1. Once: `node server/scripts/release/make.ts key`. The command creates a key in `~/.crm-release` and writes its public part into `shared/src/upgrade/keys.ts` by itself, commit that file. Copy the key to a separate drive. Lose it, and there will be nothing to update the installed systems with. If a stranger gets it, they will be able to update those systems instead of you.
2. Write what is new in plain words in two files: `CHANGELOG.md` in English and `CHANGELOG.ru.md` in Russian. They must have the same version, the same sections and the same number of items, otherwise the release is not built. An administrator sees the list in their own language. The third number grows with fixes, the second with new features, the first when a version needs attention.
3. Sign and publish [the list of bridges](#the-list-of-bridges): `node server/scripts/release/bridges.ts --send`, then `git add deploy/files/bridges.json` and a commit. Without it the release is not built. Merge everything into `main` without a tag, run the “Мосты” (Bridges) check on GitHub and wait until it is green.
4. `npm run release -- 1.4.0`. The command checks the texts, the types and all the tests, takes a snapshot of a “company” on the new version for future checks, builds the archive and signs it. The result is in the `releases` folder.
5. Commit the snapshot and put the archive on a trial server.
6. `npm run release -- 1.4.0 --send`. The command pushes `main`, puts the archive and `versions.json` into a draft release on GitHub and sets the tag. GitHub checks everything once more, builds the Docker image and opens the release by itself: from that minute every CRM sees it.

The version number stands only at the top of `CHANGELOG.md`; do not change it in `package.json`. All the steps in order: [Releasing a version](../docs/en/develop/release.md).

`npm run release -- 1.4.0 --trial` builds the same without tests and with a one-time key. Such a file can only be installed on a clean server, a working CRM does not accept it.

### The list of bridges

Once a month, sometimes urgently. Check the new bridge version on a test server, add it at the top of `LIST` in `server/scripts/release/bridges.ts` and raise `no`. Then `node server/scripts/release/bridges.ts --send`: the command compares the size and the checksum with GitHub, signs the list with the same key and publishes it as a separate release named `bridges`. No new CRM release is needed. Commit `deploy/files/bridges.json`: it also ships with the CRM itself. Found a fault in a published version: give it `mark: 'stop'` and explain it in `why`.

### What must not change after a release

- **Migrations.** People already have them. A new one gets a number greater than the last released one.
- **The format of documents.** Descriptions of processes, sections, reports and the setup file are read through `shared/src/upgrade/formats.ts`. If you change their structure, raise the format number and add a step from the old one. What is stored in the database is not rewritten, the step runs on reading.
- **Snapshots** in `server/test/fixtures`. Every release must open any of them and bring the running requests to the same result as before.

The initial content and the ready solutions are not applied during an update: only a new company needs them.
