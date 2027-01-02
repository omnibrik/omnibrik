<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/omnibrik-dark.svg">
    <img src="docs/logo/omnibrik.svg" alt="Omnibrik CRM" width="320">
  </picture>
</h1>

<p align="center">Build the CRM your company needs</p>

<p align="center">
  <a href="README.ru.md">Русская версия</a> ·
  <a href="docs/en/README.md">Documentation</a> ·
  <a href="docs/en/install.md">Install</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

**Omnibrik CRM** is a self-hosted CRM and process builder that you set up yourself: tables, processes, roles, finance, documents and conversations with clients. It runs on your own server, and AI agents can work in it with exactly the permissions you give them.

![A process in the builder: steps, branches and settings on the right](docs/img/en-builder.png)

## What makes it what it is

**Start from something ready.** The catalog has whole businesses: a salon, a clinic, a school, a shop, a sales team, a car service, renovation, rentals, an agency and more. They come with roles, tables, processes and reports. Single processes have a catalog of their own: time-off request, payment approval, payment reminder. You can change all of it. [The full list](docs/en/ready.md).

**Everything is built from parts.** Hence the name: *omni* means everything, *brik* is a brick. There are no roles, tables or processes hard-coded for a particular business. A repair shop, an online store and a sales team assemble their own from the same parts: field types, process steps, permissions, report blocks. A change can be tried in a sandbox and undone.

**AI agents are first-class.** Claude, ChatGPT and other programs connect over the open MCP protocol. You say “make a return process, a manager decides the disputed ones”, and the agent builds a draft in the same builder you use. You choose what it may see and what it must ask about, and every change it makes can be undone. No agent is required, and AI is off until you turn it on.

**Your server, your data.** One Node.js process and PostgreSQL. No telemetry. The system talks to the outside only for what you have set up: mail, Telegram, services in your processes, exchange rates. Once a day it asks GitHub whether a new version is out, sends nothing about you, and you can turn that off.

## Try it

You need [Docker](https://docs.docker.com/get-started/get-docker/):

```sh
git clone https://github.com/omnibrik/omnibrik-crm.git
cd omnibrik-crm
CRM_LANG=en docker compose up
```

In PowerShell: `$env:CRM_LANG = 'en'; docker compose up`.

The first build takes a few minutes. Then the login and a temporary password appear in the output. Open `http://localhost:4000`: a wizard helps you choose a ready setup. Without Docker you need Node.js 26, see [Install](docs/en/install.md).

To run a company there is an [installation on your own server](docs/en/server.md): Ubuntu 24.04 and one script that brings the database, the certificate and everything else. [Docker](docs/en/docker.md) works on other servers.

Either way a backup is made and checked every night, and a new version is installed with the “Update” button. The system rehearses the update on a copy first and goes back by itself if something does not match.

## What is inside

- **Tables** with 21 field types, formulas, rollups, boards, a calendar by hours and people, a booking grid, import from Excel and duplicate search.
- **Processes**: tasks, approvals, conditions, loops over records, waiting, documents, requests to other services, code in a sandbox. Versions, a dry run and monitoring.
- **Roles and permissions** down to a record and a field, visibility rules inside each process, encrypted secrets, two-step sign-in, an audit log.
- **Finance**: accounts, currencies, budget, payroll runs, commissions and levels.
- **Clients**: one inbox for email, WhatsApp, Telegram, Instagram and website chat, a client portal, booking by link.
- **The company**: chats, announcements, a knowledge base, shifts, reports.
- **On a phone**: an icon on the home screen, a bar at the bottom, drafts that survive a lost connection.
- **Any country**: the company chooses the first day of the week, the look of dates, paper, local phone numbers and currencies.
- **Appearance**: six themes, each light and dark. The company sets the shared one, and employees can choose their own.
- **For programs**: an HTTP API with an OpenAPI description, signed webhooks, modules.

![A day at a salon: a column for every specialist, bookings by hours and statuses](docs/img/en-calendar.png)

![A section of a manager: figures for today, a board of orders and a chart](docs/img/en-home.png)

![The same page in six themes: Classic, Cards, Pastel, dark Neon, Indigo and Ruby](docs/img/en-themes.png)

## Learn more

| For | Begin with |
|---|---|
| Everyone | The picture guide, 53 pages: the file `guide-en.pdf` in the release, the words are in [docs/guide/en.md](docs/guide/en.md) |
| An employee | [Signing in and finding your way](docs/en/staff/start.md) |
| An administrator | [The first day](docs/en/admin/first-day.md) and [Company rules](docs/en/admin/rules.md), then the recipes: [stock](docs/en/recipes/stock.md), [booking](docs/en/recipes/booking.md), [payments](docs/en/recipes/payment.md), [email campaign](docs/en/recipes/mailing.md) |
| Someone with an AI agent | [AI agents](docs/en/agents.md) |
| A developer | [Your first change](docs/en/develop/start.md), [API and webhooks](docs/en/api.md), [Writing a module](docs/en/modules.md) |

The same pages open inside the system.

## State of the project

The current version is 1.5.0. The project is covered by automated tests that run against a real PostgreSQL, and before a release the installation, updates and restoring are run on a clean Ubuntu and in Docker. But few companies have used it so far: see [what has been tested and what has not](docs/en/server.md). Make backups, and check payroll and tax calculations with an accountant. The interface is in Russian and English; the comments in the code are in Russian.

There are no ready connections to banks or telephony in the box: they need your own contracts and are added with modules or through the API.

## Contribute

Ideas, bug reports and changes are welcome: [CONTRIBUTING.md](CONTRIBUTING.md). Found a vulnerability? Please do not open an issue, see [SECURITY.md](SECURITY.md).

## License

[Elastic License 2.0](LICENSE). Anyone may install the CRM for their own company and change it, for free and with any number of people. Only the owner of the project and its [partners](https://github.com/omnibrik/omnibrik-crm/issues/new?template=partner.yml) may offer it to others as an online service. Modules and programs that talk to the CRM through its open interfaces may have any license. More in the [summary in plain words](docs/en/license.md) and in [NOTICE.md](NOTICE.md).
