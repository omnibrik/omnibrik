# Docker on a server

The second way to install a live system: when the server is not Ubuntu 24.04 or everything of yours lives in Docker. Nightly backups, updates at the press of a button and going back to the previous version work here just as with the [one-command installation](server.md). What is left to you is the address with a certificate and a second place for backups. If you are free to choose, take the one-command installation.

How to start the system for the first time is described in [Install](install.md). One CRM process needs 270–450 MB of memory, the rest is for the database: 4 GB is enough for a company of up to a hundred people. An update needs free disk space: three and a half times the size of the database and 1 GB more. If there is not enough, the system says so before it begins.

## Address and https

Without `https://` passkeys (Face ID, fingerprint), AI agents’ sign-in and the icon on the phone screen do not work. So a proxy stands in front of the CRM: it holds the certificate and passes requests on.

In the file `.env`:

```
CRM_URL=https://crm.example.com
CRM_TRUST_PROXY=1
CRM_DB_PASSWORD=a-long-random-password
```

The shortest way is [Caddy](https://caddyserver.com), it gets and renews the certificate itself:

```
crm.example.com {
  reverse_proxy 127.0.0.1:4000 {
    flush_interval -1
    lb_try_duration 30s
  }
}
```

The same for nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:4000;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_buffering off;
  proxy_read_timeout 1h;
  client_max_body_size 30m;
}
```

Check three things:

- The proxy passes every path, not only `/api`: AI agents need `/mcp` and `/.well-known/`.
- It does not buffer responses, otherwise new tasks and messages appear with a delay.
- Port 4000 is closed from outside. With `CRM_TRUST_PROXY=1` the system believes the proxy about where a person came from, and anyone who gets past it can fake that address.

A CRM release file is larger than 30 MB, but it is uploaded in parts. There is no need to raise `client_max_body_size` for updates.

> Choose the address once. If `CRM_URL` changes, old passkeys stop working and AI agents have to be connected again.

## Backups

Every night the system makes a full backup by itself: the database, employees’ files and `secret.key`, the key that encrypts the passwords of connected services. Then it restores the backup separately and checks that everything is there. When to make them and how many to keep is decided in the CRM: [Updates and backups](admin/updates.md).

Backups are kept in the `backups` folder next to `compose.yml`, each in a folder of its own with the date in its name. Name another folder, better on another disk, in `.env`: `CRM_BACKUPS=/mnt/backup/crm`.

Take them to another computer: a broken disk takes away both the system and the backups next to it. The folder is closed to everyone but `root`, so you need `sudo`:

```sh
sudo rsync -aH --exclude '*.part' backups/ backup@203.0.113.5:/crm/
```

Put this line on the server’s schedule. The `-H` option matters: an employee’s file that has not changed is shared by all the backups, and without the option it would be sent as many times as you have backups. Keep the second place closed: a backup holds everything the company knows.

The CRM warns you about a missed backup by itself. After how many hours is chosen on the **Server and storage** page.

## Restore

Is the system running? Open **Updates and backups** and press **Restore** next to the backup you need. The whole system returns to that day, and the current state is saved as a separate backup.

Is the server gone? Install the CRM on a new one, the same version as in the backup or a newer one, and bring back the old `.env` file. The version is written in the backup’s `meta.json` file.

1. Put the folder of the backup, for example `20270101-030000-daily`, into the `backups` folder next to `compose.yml`.
2. Start the CRM and sign in with the temporary password, as on the first day.
3. Open **Updates and backups**: the backup is already in the list. Press **Restore**.

Everything comes back: people, roles, records, files and the key. Then sign in with your old password. If you add the folder while the CRM is running, the backup appears in the list within 15 minutes or right after a restart.

## Update

Usually the button is enough: [Updates and backups](admin/updates.md). The new version goes into the data folder and stays there after a restart, so there is no need to rebuild the image for it.

The button updates the CRM itself and leaves PostgreSQL and the system inside the images alone. New versions of the CRM do not need that either. Update them every few months, for the security fixes:

```sh
git pull
docker compose pull db
docker compose build --pull
docker compose up -d
```

The same commands install a new version on ARM processors, which have no release file.

The system installs the version from a new image just as carefully: a backup, a rehearsal, a comparison. If something does not match, the previous version keeps working, and the reason is shown on the same page. If the button has already installed a version newer than the one in the image, that version stays.

## The administrator cannot sign in

```sh
docker compose exec crm node deploy/box-work.ts reset
```

The command prints a one-time password, removes the second step and closes the earlier sessions. Is there more than one administrator? Name the login: `reset anna`. Was their access closed? Add `--unblock`. The other administrators get a notification.

## What is inside the container

Two of them work there: the service as `root` and the CRM itself as the `node` user. The CRM only asks for an update or a backup, and the service checks the signature and does the work. So a CRM that has been broken into cannot replace its own program or erase the backups.

Have you connected [WhatsApp from a regular number](admin/whatsapp.md), or [Telegram](admin/telegram.md) or [Instagram](admin/instagram.md) from a regular account? Then there is a third one: a third-party bridge program running as the `crmb` user. If you connect several messengers, there is a program for each of them with the same user, and they can read each other’s data. On Ubuntu the users are different. A bridge has no memory limit in Docker, on Ubuntu it is 400 MB. The program usually needs 100. A bridge cannot see the company’s files, the key or the database password. It is not in the image: it is downloaded from its authors when someone installs it with the button. It shares a network with the CRM and the database, and there is nothing to close it with inside the container. So while the database password is still the one from the example, the bridge program cannot be installed: everyone knows that password.

Does the **Channels** page say that the image was built earlier? Build it again in the folder with `compose.yml`, your data stays in place:

```sh
git pull
docker compose build --pull
docker compose up -d
```

Have you updated the CRM with the button while the image is still the earlier one? For the first 15 minutes this page answers that the service is still checking whether the program can be installed here.

### A bridge without access to GitHub

The server cannot reach GitHub? Download the file `mautrix-whatsapp-amd64` from the [authors’ page](https://github.com/mautrix/whatsapp/releases) on another computer, move it to the server and put it into the data folder. For Telegram it is `mautrix-telegram-amd64` from [its page](https://github.com/mautrix/telegram/releases), for Instagram `mautrix-instagram-amd64` from [its page](https://github.com/mautrix/meta/releases), the rest is the same. The version in the name is the one the **Channels** page shows:

```sh
docker compose exec -u node crm mkdir -p /data/bridges
docker compose cp mautrix-whatsapp-amd64 crm:/data/bridges/mautrix-whatsapp-0.2612.0-amd64
docker compose exec crm chown -R node:node /data/bridges
```

Then press **Install** or **Update** on the **Channels** page. The file is checked against the signed list, and a different one will not be installed.

### Change the database password

`CRM_DB_PASSWORD` from `.env` sets the password only while there is no database yet. Is the system already running? First change it in the database itself:

```sh
docker compose exec db psql -U crm -d crm -c "alter user crm password 'NEW'"
```

Put your own password instead of `NEW`, for example from `openssl rand -hex 24`. Use only Latin letters and digits: it becomes part of the database address, and other characters will break it. Then put the same password into `.env`, the `CRM_DB_PASSWORD=` line, and run `docker compose up -d`.

## Without Docker, by hand

You need Node.js 26 and PostgreSQL 18. Create the database with ICU ordering, otherwise lists are sorted wrongly:

```sql
create role crm login createdb password '…';
create database crm owner crm encoding 'UTF8'
  locale_provider icu icu_locale 'en-US' locale 'C' template template0;
```

The `createdb` right is needed for the rehearsal of an update and for the [sandbox](admin/changes.md): both live in a separate database next to the live one. Was the role created earlier without it? `alter role crm createdb;`. In Docker it already has it.

Install only what the server needs and start it:

```sh
npm ci && npm run build
npm ci --omit=dev --workspace=server --workspace=shared
NODE_ENV=production DATABASE_URL=postgres://crm:…@127.0.0.1:5432/crm \
  CRM_DATA=/var/lib/crm CRM_URL=https://crm.example.com CRM_TRUST_PROXY=1 \
  node deploy/box.ts
```

Backups and the “Update” button are here too, if this machine has `pg_dump` and `pg_restore` no older than the database itself. Without them the CRM works as usual, and the updates page says what is missing. Backups are kept in `system/backups` inside the data folder, `CRM_BACKUPS` sets another place.

Here the service and the CRM run as the same user, so backups are protected from a break-in less well than in Docker. All the more reason to take them to another computer.

No button, or it did not suit you? Stop the CRM, get the new version into the same folder (`git pull`), repeat the installation and start it again. The service makes a backup, a rehearsal and a comparison, as with a Docker image. If you have no service, save the database and the data folder yourself first: without them there will be nothing to go back to.

Stop it with the `SIGTERM` signal and give it 40 seconds: the server finishes what it has begun.

The other variables are listed in [Production server](server.md), a sample file is in `.env.example`.
