# Releasing a version

For the owner of the project. A release is one version in two forms: a signed file for the “Update” button and for [your own server](../server.md), and a [Docker](../docker.md) image. Both live on GitHub, and every installed CRM takes them from there.

## The number

`1.4.2`: the third number grows with fixes, the second with new features, the first with something that needs an administrator’s attention.

The number is set in one place: the top heading of `CHANGELOG.md`, for example `## 1.4.2, 2027-03-01`. `CHANGELOG.ru.md` repeats it. The release command, the tag on GitHub, the CRM itself and the modules that need a certain version all take it from there. `package.json` says `0.0.0`: that is not the version of the CRM, and there is no need to change it.

## What a new version promises

The system stands in different companies. An update has no right to break their tables, processes and running requests:

- it is installed with the button on the site from any released version, and nothing is changed on the server itself. Everything it needs, even Node.js, is inside the release file, the database stays PostgreSQL 18, and a new variable or folder cannot be required;
- migrations only add, and a new one gets a number greater than the last released one. Removing a column takes two releases;
- old documents (processes, sections, reports, the setup file) are always readable. If the structure of a document changes, raise the format number and add a step to `shared/src/upgrade/formats.ts`;
- a new feature that changes behavior arrives turned off;
- API operations and names of kinds are not renamed;
- released snapshots in `server/test/fixtures` do not change. Every release must open any of them and bring the running requests to the same result as before.

## Once: the key

```sh
node server/scripts/release/make.ts key
```

The command creates a key in `~/.crm-release`, outside the project, and writes its public part into `shared/src/upgrade/keys.ts` by itself. Commit that file. While the list of keys in it is empty, the CRM accepts no file at all.

> Copy the key to a separate drive. Lose it, and there will be nothing to update the installed systems with. If a stranger gets it, they will be able to update those systems instead of you. That is why the key is not on GitHub and must never be.

## Every time

1. Write what is new in `CHANGELOG.md` and `CHANGELOG.ru.md`, in plain words, for people. The versions, the sections and the number of items must be the same in both. The sections are “New”, “Changed”, “To do”, “Fixed”. If the first number grows, “To do” is required.
2. Sign and publish [the list of bridges](#the-list-of-bridges) if it has changed or does not exist yet:

   ```sh
   node server/scripts/release/bridges.ts --send
   git add deploy/files/bridges.json
   ```

   Then a commit. The list ships with the CRM: without it, or with an old one, the release is not built.
3. Send all of this to `main`, without a tag yet, and wait for the checks to turn green. Then open the “Actions” page on GitHub, the “Мосты” (Bridges) check, press “Run workflow” and wait until every bridge and Docker are green. It does not start before a release by itself, and only checks that are already in `main` have the button.
4. Install a bridge with the button in Docker, as a person would: the code from `main`, your own `CRM_DB_PASSWORD` in `.env`, `docker compose build`, then `docker compose up -d`, the **Channels** page. Did it fail? Fix it now: a release built before the fix would have to be made again.
5. Put the new number into the installation commands: `docs/en/server.md`, `docs/ru/server.md`, `deploy/README.md`, `deploy/README.ru.md`. Not earlier: the help would send people for a version that does not exist yet. Then build the file on your own computer, in a folder without uncommitted changes:

   ```sh
   npm run release -- 1.4.2
   ```

   The command checks the texts, the types and all the tests, takes a snapshot of the version, builds the file and signs it. `crm-1.4.2.tar` and `versions.json` appear in the `releases` folder.
6. Commit the snapshot: `git add server/test/fixtures/1.4.2` and a commit.
7. Put the file on a trial server: `sudo crm update main --file crm-1.4.2.tar`, or use the **Upload release file** button.
8. Send the release:

   ```sh
   npm run release -- 1.4.2 --send
   ```

   The command pushes `main`, puts both files, the guide and the documentation in PDF into a draft release on GitHub and sets the tag `v1.4.2`. It takes the GitHub sign-in from git, and where there is none, from the variable `GITHUB_TOKEN`.

GitHub does the rest: it runs all the checks once more, compares the signature of the files, builds the Docker image and opens the release by itself. From that minute every CRM learns about it, each asks once a day.

A check has failed, the tag differs from `CHANGELOG.md`, or the free minutes have run out? The release stays a draft, and nobody sees it. Read the reason on the “Actions” page:

- the check itself or a GitHub machine let you down: the “Re-run failed jobs” button repeats only what has failed, and the release opens by itself;
- you have fixed a check or the help: repeat step 8, the file stays the same;
- you have fixed the program itself: delete the folder `server/test/fixtures/1.4.2`, commit that and start from step 5.

Are you sure of the build without the checks? Open the draft by hand: the “Releases” page, “Edit”, “Publish release”.

To build without tests and a key: `npm run release -- 1.4.2 --trial`. Such a file can only be installed on a clean server, a working CRM does not accept it. Create the key before the trial build: a CRM installed from it can then be updated with real releases. Without the key you would have to install it again.

## Not on GitHub

You can keep `crm-1.4.2.tar` and `versions.json` on any site with `https://` as long as they are next to each other. An administrator enters the address of `versions.json` on the **Updates and backups** page, the line **From your own place**. Your own repository on GitHub is named there too, the address of the repository itself is enough.

## The guide and the help as PDF

The picture guide lives in `docs/guide`: the words are in `ru.md` and `en.md`, and the program takes the screenshots.

```sh
npm run build
npm run guide en
npm run guide:docs en
```

The first command builds the site. The second one starts a separate empty system, fills it with a made-up workshop, takes the screenshots in Edge or Chrome and puts them together as `guide-en.pdf`. The third one makes `docs-en.pdf` from this help. The same works with `ru`.

Changed a screen? Run the guide again: if a marked place is gone, the command names the page. If you change only the words: `npm run guide en -- --text`. Build both languages before you send the release: the files lie in the root of the project, and the send command attaches them by itself. It does not take a guide of an earlier version.

The logo, the picture of the organization on GitHub and the picture for links are in `docs/logo`. `node server/scripts/logo.ts` builds them.

## The snapshot of a version

A snapshot is a made-up company that uses every feature of the version, with requests that have stopped at each step. Later releases use it to check that an update has lost nothing. Until the version is out, the snapshot is a draft, and the test takes it again when migrations change. The final one is made by the release command.

## The list of bridges

[WhatsApp from a regular number](../admin/whatsapp.md), and [Telegram](../admin/telegram.md) and [Instagram](../admin/instagram.md) from a regular account work through third-party programs. Their new versions come out about once a month, sometimes urgently, and without your signature no CRM installs them. So once a month:

1. Every week GitHub itself installs the latest version of each program next to the CRM, on Ubuntu and in Docker, and goes as far as the code on the screen. For Telegram, where the code needs real keys, it stops when the program is ready, and for Instagram at the question about the username and password: it never enters them. If all is well, an issue appears with a ready entry for the list.
2. Check this version on a trial server with a real number or account.
3. Add the entry to the top of `LIST` in `server/scripts/release/bridges.ts` and raise `no`.
4. `node server/scripts/release/bridges.ts --send`. The command compares the checksum with GitHub, signs the list with the release key and publishes it. This needs no new CRM release, working systems see it by themselves.
5. Commit `deploy/files/bridges.json`: with the next release it also reaches the servers that cannot reach GitHub.

A version turned out to have a problem: `mark: 'stop'`, the reason in `why`, and a bigger `no`. Administrators get a warning. Do not remove lines from the list. Do not publish the program itself anywhere: we do not distribute it.

## Checks on GitHub

| Check | What it does |
|---|---|
| Types and texts | `npm run check`, the check of this help |
| Tests | All tests with a real PostgreSQL, spread over several machines. A file that failed is run once more, and a warning on the run page says why it did not pass the first time |
| Docker | The image builds and answers, updates with the button, goes back to the previous version and comes up from a backup in an empty place |
| Button | Released versions, the very first one with the button and the latest, run in Docker as they are. The new one comes to them with the button, with the first number growing, and then they go back |
| Install | A trial release is installed on a clean Ubuntu: a company, a backup, restoring, updating and going back, moving. The same when the very first version was there before |
| Secrets | Looks for keys and passwords in the changes |
| Dependencies | Known vulnerabilities and licenses: free ones only |
| Sign-off | Every commit has a `Signed-off-by` line |
| Bridges | Every week and with the button: whether the signed list is intact, whether the bridge installs with the button and with the command on a clean Ubuntu and with the button in Docker, whether everything it does not need is closed to it, whether the sign-in gets as far as the code, or, for Instagram, the question about the username and password, whether the bridge comes back by itself after a restart. Does not hold up a CRM release, so before a release you start it by hand |

In a public repository they run on every push. A private one has few free minutes, so the tests, Docker, the button and the installation run only on a release tag and with the “Run workflow” button on the “Actions” page, the others as usual. The button asks what to run: everything or one part.
