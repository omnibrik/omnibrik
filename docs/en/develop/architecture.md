# How it is built

The detailed rules are in [`ARCHITECTURE.md`](../../../ARCHITECTURE.md) (in Russian). This is a short map for finding the right place.

## The main idea

There is not a single role, table or process of a company in the code: all of it is data. The code only knows kinds: kinds of fields, steps, permissions, report blocks. If a task makes you write “if the role is accountant”, you need a new kind of setting, not a condition in the code.

## Folders

| Folder | What is in it |
|---|---|
| `shared/src` | Types and pure logic shared by the server and the browser: formulas, process checks, money, permissions. No dependencies |
| `server/src/core` | The core: permissions, table records, money, events, operations |
| `server/src/modules` | One folder per section. Each module adds its routes |
| `server/migrations` | The database schema, SQL files in order of their numbers |
| `server/test` | Tests. The stand in `helpers.ts` starts the system with a database of its own |
| `web/src/pages` | One folder per section of the interface |
| `web/src/ui` | Common buttons, fields, windows |
| `deploy` | Installation on a server, starting, backups and updates |
| `docs` | This help. It also opens inside the system |

The server has no build step: Node.js runs TypeScript directly. That is why imports are written with `.ts`, and `enum` and `namespace` do not work.

Some names in the code differ from the words on the screen: a table is `base`, a record is `row`.

## The path of a request

1. A route in `server/src/modules/<section>` parses the input: `read(schema, req.body)`.
2. It checks the permission: `need(req, 'finance_view')`, `needBase`, `needProcess`. The interface only hides buttons, the server always decides.
3. It changes data in one transaction: `sql.begin(async (tx) => …)`.
4. Whatever must happen after it goes to the queue: `emit(tx, …)`.
5. It tells open pages that the data has changed: `push`. They read it again themselves.

## What you must not do

- Write table records past `core/rows.ts` or money past `core/ledger.ts`. The checks, history and events are there.
- Multiply or divide money by 100. A dollar has two digits, USDT six, bitcoin eight. Use `toMinor` and `toMajor`.
- Read first and write later without a lock. Ten people will press the button at once: you need `for update` or a unique index.
- Change a migration that has been released. A fix is a new file with a number greater than the last released one.
- Change the structure of stored documents without a step from the old one: an old process must always be readable. More in [Releasing a version](release.md).
- Take “today” from `new Date().toISOString()`: that is the day in Greenwich. The company’s day comes from `companyToday()`, the start of the week from `startOf`.
- Keep something shared in the memory of a process: there may be several server processes. Messages, locks and shared counters are in `core/bus.ts`.
- Rename kinds of steps, fields and permissions. They are written in the databases of working companies.
- Show secrets in the log, in answers or in errors.
- Glue SQL from strings or insert HTML into a page.

## Two contracts

Everything the system can do must be available to a person and to a program. So a new feature goes through one of two registries:

- `registerConfigPart`: a part of the single setup. Transfer, undo, templates and the work of AI agents come from it by themselves;
- `registerOperation`: an operation. The API, permissions in keys, a tool for an agent and a call from a module come from it by themselves.

A feature that is in neither is considered unfinished.

## Where to look

| You need | Open |
|---|---|
| How a request moves | `server/src/modules/engine/run.ts` and `steps.ts` |
| How a process is described | `shared/src/process.ts` |
| Checks before publishing | `shared/src/validate.ts`, `publish.ts` |
| Permissions | `shared/src/rights.ts`, `server/src/core/access.ts` |
| Ready templates and the process catalog | `server/src/modules/config/templates`, `recipes`, the steps are in [Add a template](template.md) |
| Company rules: a new question is one entry | `shared/src/choices.ts` |
| Habits of a country: week, dates, paper, phones | `shared/src/habits.ts`, `phones.ts`, `zone.ts` |
| Who sees what in a request | `shared/src/sight.ts`, `server/src/modules/engine/sight.ts` |
| How a value of one kind becomes another, a threshold at the exchange rate | `shared/src/cast.ts` |
| Several server processes | `server/src/core/bus.ts` |
| Formats of documents and steps between them | `shared/src/upgrade/formats.ts` |
| Installation, backups, updates, the `crm` command | `deploy/`, the order of an update is in `deploy/lib/flow.ts` |
| Starting and the service in Docker and from your own folder | `deploy/box.ts` |
| Where new versions come from | `server/src/modules/system/source.ts` |
| Pages of the interface | `web/src/app/App.tsx` |
| Colors and spacing | the top of `web/src/styles.css` |
| The mark of the project | `shared/src/logo.ts`, the files are in `docs/logo` |

## A second copy next to the first

To leave the main one alone, set a different database, ports and data folder:

```sh
CRM_DB=crm_try CRM_PORT=4100 CRM_DATA=./data/try npm run server
CRM_PORT=4100 WEB_PORT=5200 npm run web
```

The database is created by itself. Run the commands in two terminal windows. This is how it is written in Linux, macOS and Git Bash; in PowerShell variables are set separately: `$env:CRM_DB = 'crm_try'`.
