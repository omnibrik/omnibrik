# Production server

One script turns a clean server into a working CRM. It brings the database, the certificate for `https://`, a firewall, nightly backups and updates at the press of a button. There is no need to install Docker, Node.js or PostgreSQL separately.

## What you need

- A server with Ubuntu 24.04 and an x86_64 processor. On another system the script stops; use [Docker](docker.md) there.
- A server with no other websites or databases: the CRM itself needs ports 80, 443 and 5432. Are they taken? The script says by what and stops.
- At least 2 GB of memory and 8 GB of free space. For a company of up to a hundred people two cores and 4 GB are enough; count disk space by employees’ files.
- A domain that points to this server, for example `crm.example.com`.

## Install

```sh
curl -fLO https://github.com/omnibrik/omnibrik-crm/releases/download/v1.5.0/crm-1.5.0.tar
tar -xf crm-1.5.0.tar install.sh
sudo bash install.sh crm-1.5.0.tar
sudo crm new main crm.example.com
sudo crm check
```

1. The first line downloads the release file. It is also on the [releases page](https://github.com/omnibrik/omnibrik-crm/releases).
2. The second one takes the installer out of it. Until you run it, nothing has checked the installer itself, so take the file only from the place where its author published it. Compare the checksum too: `sha256sum crm-1.5.0.tar` shows the same as is written next to the file on the release page.
3. The script checks the signature of the release and installs everything it needs. Was it interrupted? Run it again, it will finish the rest.
4. `crm new` creates the company and prints the address, the login and a temporary password. `main` is its name on the server, you can choose your own.
5. `crm check` makes sure that the address opens, the inner port is closed from outside, client addresses are detected correctly and backups are being made.

The installer speaks the language of the server. To choose another one, name it right away: `sudo CRM_LANG=en bash install.sh crm-1.5.0.tar`.

> Choose the address once. Passkeys (Face ID, fingerprint) and AI agent connections are tied to it. You can change it, but the passkeys will have to be added again and the agents connected once more.

Then sign in and go through [The first day](admin/first-day.md).

## What has been tested by version 1.5.0

Before a release the whole path is run on a clean Ubuntu 24.04 with the real systemd, PostgreSQL, Caddy and firewall: the installation, a new company, `crm check`, a backup to a second place, a restore from it, an update with the button and with the command, going back to the previous version, a move in one file. The same goes for the real Docker: an update with the button, a restart, going back, a new image, starting on an empty machine from a backup.

These checks run on one-off machines at GitHub. Two things that you will have are missing there: a real domain with a Let’s Encrypt certificate and data from years of work. So make the first installation on a trial server. Move your data when `crm check` has no remarks and a backup has been restored.

WhatsApp, Telegram and Instagram are installed with the button there too, restarted and removed: on Ubuntu and in Docker. Those machines have no accounts, so signing in and messaging were tested separately, with real accounts on a trial server.

## Backups

A backup is made every night and kept in `/var/backups/crm/main`. It holds the database, employees’ files and the key that encrypts the passwords of connected services. The system restores every backup separately and checks that everything is there. When to make them and how many to keep is decided in the CRM: [Updates and backups](admin/updates.md).

A second place is a must: a broken disk takes the backup away together with the system.

```sh
sudo crm backup-to main /mnt/backup   # another disk
sudo crm backup-to main backup@203.0.113.5:/crm   # another server, signed in with the SSH key of the root user
```

Another server has to let you in without a password. Prepare it once: it needs the folder `/crm` and the `rsync` program.

```sh
sudo ssh-keygen -t ed25519   # if root has no key yet; leave the key without a passphrase
sudo ssh-copy-id backup@203.0.113.5
sudo ssh backup@203.0.113.5   # signed in with no questions: ready
```

The second place keeps everything that has been sent there. An expired backup disappears from it a week after it was deleted here, so neither a mistake nor a break-in can remove both at once. Use `--hold 30` for another period. Is the backup folder on the server itself gone? Everything stays on the second place. Give each server its own folder, and keep the disk connected: without it the system does not write the backup next to itself, it reports an error.

Keep the second place closed: whoever can read a backup can read everything. To keep the key from going there, add `--without-key` and save `/var/lib/crm/main/data/secret.key` separately. Without it nobody can read the passwords of connected services from a backup, not even you.

## Update

The easiest way is from the CRM: it finds a new version on GitHub by itself and installs it at the press of a [button](admin/updates.md). The same on the server, from a file:

```sh
sudo crm rehearse main --file crm-1.5.0.tar   # only a rehearsal, the live system does not change
sudo crm update main --file crm-1.5.0.tar
```

1. The system checks the signature, the free space and whether your version can be updated to this one.
2. Makes a full backup.
3. Restores it into a temporary database, moves it to the new version and compares records, requests, balances and permissions.
4. Closes the CRM with an “Updating” page and waits for the actions in progress.
5. Moves the real database and compares once more.
6. Opens the CRM.

Nothing touches the live system before step four. After it any error, even the server being switched off, brings back the previous version and the previous data.

The button updates the CRM itself and leaves Ubuntu, PostgreSQL and Caddy alone. New versions of the CRM do not need that either. Update them every few months, for the security fixes: `sudo apt update && sudo apt upgrade`.

## Go back

The new version does not suit you? `sudo crm back main` brings back the previous one with the data as it was at the moment of the update. What was done after that stays only in a backup, and the system tells you how many requests, records and transactions that is.

The update was interrupted and the system does not open: `sudo crm repair main`.

## Restore

```sh
sudo crm backups main
sudo crm restore main 20270101-030000-daily
```

The whole system returns to the day of the backup. The current state is saved as a separate backup first, and everyone has to sign in again.

Is the server gone? Install the same version of the CRM on a new one and create a company with the same name and address. Bring the backup you need from the second place to `/var/backups/crm/main` and restore it:

```sh
sudo rsync -a backup@203.0.113.5:/crm/main/20270101-030000-daily /var/backups/crm/main/
sudo crm restore main 20270101-030000-daily
```

Did you keep the key separately? Put `secret.key` into the folder of this backup first.

You can name the old second place on the new server too: the old backups stay there. The system no longer removes them on its own, so delete the ones you do not need by hand.

## The crm command

| Command | What it does |
|---|---|
| `crm list` | Every company on the server: address, version, space, latest backup |
| `crm check` | Checks the installation |
| `crm start`, `stop`, `restart` | Start, stop, restart |
| `crm logs main --follow` | The server log |
| `crm backup main` | Make a backup now |
| `crm set main --memory 4G` | The memory limit. In the same way `--processes 3`, `--url …`, `--env CRM_OFFICE=/usr/bin/soffice` |
| `crm bridge main wa`, `… tg`, `… ig` | The WhatsApp, Telegram and Instagram bridges: whether they are installed and running. More [below](#messenger-bridges) |
| `crm admin reset main` | A one-time password if the administrator cannot sign in |
| `crm remove main` | Stop and delete in 30 days. Changed your mind: `crm keep main` |

Run the commands with `sudo`. The full list is printed by `sudo crm`. If there is one company on the server, you can leave out its name.

## Several companies and moving

`sudo crm new shop shop.example.com` creates a second company next to the first. Each has its own user, database, folder, memory limit and backups, and one cannot see another.

To move to another server:

```sh
sudo crm export main /root/main.tar.gz   # on the old one
sudo crm new main crm.example.com --from /root/main.tar.gz   # on the new one
```

Then stop the old system, otherwise both will write to your clients. The file holds the whole company together with the key: pass it privately and erase it.

## Messenger bridges

[WhatsApp from a regular number](admin/whatsapp.md), and [Telegram](admin/telegram.md) and [Instagram](admin/instagram.md) from a regular account work through a bridge. These are separate third-party programs, one for each messenger: they are not part of the CRM, and the server downloads them from their authors when an administrator presses **Install** on the **Channels** page. Usually you do not need the commands. The examples below are for WhatsApp, for Telegram write `tg` instead of `wa`, for Instagram `ig`.

```sh
sudo crm bridge main wa            # what is installed and whether it runs
sudo crm bridge main wa install    # install
sudo crm bridge main wa update     # update: if the new one does not work, the previous one comes back
sudo crm bridge main wa restart    # restart
sudo crm bridge main wa remove     # remove together with the keys of the numbers
sudo crm logs main wa              # the log: no phone numbers, names or texts in it
```

The server cannot reach GitHub? Download the file `mautrix-whatsapp-amd64` from the authors’ page and name it: `sudo crm bridge main wa install --file mautrix-whatsapp-amd64`. The file for Telegram is called `mautrix-telegram-amd64`, for Instagram `mautrix-instagram-amd64`. The server still checks it against the signed list and will not install a different one.

The Telegram bridge needs keys: enter them on the **Channels** page first, otherwise the command refuses and says why. The Instagram bridge needs no keys.

Every bridge has its own user, a memory limit of 400 MB and no open ports. The company’s files, the database and the internal network are closed to it. If the CRM goes down, the bridge waits for it for about 15 minutes and passes on the messages it has received. If the CRM is down for longer, some messages may not arrive, and the CRM warns about that. The sign-ins of numbers and accounts are in `/var/lib/crm-bridge`, in the folders `main-wa`, `main-tg` and `main-ig`, and are not included in a backup: after a move you sign in again.

## Server settings

Almost everything is set up in the CRM itself. The environment only holds what belongs to the machine. On your own server these variables are changed with `crm set`, in [Docker](docker.md) they go into the file `.env`.

| Variable | What for |
|---|---|
| `CRM_URL` | The address people open |
| `CRM_TRUST_PROXY` | `1` if one proxy stands in front of the CRM |
| `DATABASE_URL` | The address of the database |
| `CRM_DATA` | The folder with files and the key |
| `CRM_BACKUPS` | The folder for backups in [Docker](docker.md) and when the CRM is started from the project folder. On your own server it is always `/var/backups/crm` |
| `CRM_HOST`, `CRM_PORT` | Where to listen. `127.0.0.1:4000` by default |
| `CRM_PROCESSES` | How many processes to run if one core is not enough. One takes 270–450 MB |
| `CRM_DB_POOL` | Database connections per process, usually 10 |
| `CRM_INNER_HOSTS` | Addresses on your own network that processes and AI may reach |
| `CRM_OFFICE` | The path to LibreOffice: PDF from your own Word templates |
| `CRM_TELEGRAM_API` | Your own Bot API server if Telegram cannot be reached |
| `CRM_MESSENGERS` | `official` to allow only [official messenger connections](admin/messengers.md#keep-only-the-official-ways). `off`: none at all. A typo means `official` |
| `CRM_CLIENT_STARTS`, `CRM_ROBOT_STARTS`, `CRM_BOT_FORMS` | How many requests per hour the system creates by itself: protection against other people’s robots |

## How to tell that everything is fine

The page **Settings**, **Server and storage** shows disk space, the event queue and the age of the backup. There you also decide what to warn about and how long to keep the log and the trash. For your own monitoring there is the address `/api/health`: it answers `{"ok":true}` when the server works and the database is reachable.

### A page answered “Something broke on the server”

The reason is recorded on the same page, under **Program faults**: what the program was doing, why it failed and how many times. Press **Copy the list** and send it to the developer. The list has no passwords and nothing from your tables. The administrator is notified about a new fault.

An AI agent reads the same list with the operation `server.state`: you can ask it to tell you what broke.

### “The saved password or key can’t be read”

The file `secret.key` in the data folder has changed: the folder was lost, or the database was moved without it. Put the previous file back from a backup and restart the CRM. It is nowhere to be found? Enter the passwords of mailboxes, bots and services again. Tables, requests and money are not encrypted with this file, they are fine.
