# Install

Which way to choose depends on what you need the system for.

| What for | How to install |
|---|---|
| To run a company | [Your own server](server.md) with Ubuntu 24.04. One script brings everything it needs: the database, the certificate, nightly backups and updates at the press of a button |
| To look around on your computer | Docker, see below |
| To run a company on another system | [Docker on a server](docker.md). The same backups and update button, the address with a certificate is up to you |
| To change the system itself | Source code, see below |

> The project is young. What is run before every release and what cannot be checked there is written in [Production server](server.md).

## Docker

You need [Docker](https://docs.docker.com/get-started/get-docker/) with the `docker compose` command and about 2 GB of free memory. On Windows and macOS start Docker Desktop first.

```sh
git clone https://github.com/omnibrik/omnibrik-crm.git
cd omnibrik-crm
CRM_LANG=en docker compose up
```

The first time the system is built for a few minutes. When it is ready, the output shows the login `admin` and a temporary password.

Open `http://localhost:4000`, sign in and change the password. Then a wizard asks for the company name, the currency and a ready solution to begin with. What to do next is described in [The first day](admin/first-day.md).

Missed the password? It is in a file:

```sh
docker compose exec crm cat /data/admin.txt
```

Stop it with `Ctrl C` or `docker compose down`. The data stays in Docker volumes and comes back next time. The command `docker compose down --volumes` erases it for good. Do not rename the project folder: its name is part of the names of the volumes, and under another name the system starts empty.

While it is running, the system puts a backup into the `backups` folder next to it every night. It tells you about a new version by itself and updates at the press of a [button](admin/updates.md).

The system is visible only from this computer. To open it to people, read [Docker on a server](docker.md).

## Source code

You need [Node.js 26](https://nodejs.org) and git. There is no need to install PostgreSQL: `npm run db` starts one of its own inside the project folder.

```sh
git clone https://github.com/omnibrik/omnibrik-crm.git
cd omnibrik-crm
npm ci
npm run db
npm run build
CRM_LANG=en npm start
```

The login and temporary password appear in the output and in the file `data/admin.txt`. Open `http://localhost:4000`.

`npm start` runs the CRM together with the service that makes backups and installs updates. The service needs `pg_dump` and `pg_restore` version 18. Your computer does not have them? The CRM works without them, only without backups and the update button.

Everything the system stores is in the `data` folder. Delete it while the database is stopped (`npm run db stop`), and the next start begins with a clean slate.

## Language and a ready company

| Variable | What it does |
|---|---|
| `CRM_LANG=en` | The new system is created in English. The default is Russian |
| `CRM_SEED=full` | Instead of the wizard, installs a ready company with roles, tables and processes |

For Docker you can also write them in the file `.env`, see the sample `.env.example`. Both work only on the first start, while the database is empty. On your own server the same is said in the command: `sudo crm new main crm.example.com --lang en --seed full`.

## Windows

Type the commands from this help in PowerShell or Git Bash. In PowerShell a variable is set separately: `$env:CRM_LANG = 'en'; docker compose up`.

## If it does not start

- `port is already allocated`: port 4000 is taken. Put another one in `.env`, for example `CRM_PORT=4010`, and the same port in `CRM_URL=http://localhost:4010`.
- `No database yet. Start it first: npm run db`: the server was started before the database.
- `The database was created by a newer version of the CRM`: the program is older than your data. Take the version that worked last, or restore a backup.
- The page opens but you cannot sign in: check that you open the same address as in `CRM_URL`.
- Still no luck? [Write to us](https://github.com/omnibrik/omnibrik-crm/issues), attach the output and remove passwords from it.
