# Updates and backups

**Settings**, **Updates and backups**: which version is installed, what is new in the next one, how to update and how to go back. The page works the same way on [your own server](../server.md), in [Docker](../docker.md) and when the CRM is started from the project folder.

## Update

The system learns about a new version by itself. The people your company has chosen, usually the administrators, get a notification, and the menu shows the line “Update to 1.4.0”.

1. Press it. At the top of the window is **To do**, if something is needed from you, and below it **What’s new**.
2. **Where to get the new version**. **Online, from GitHub**: the CRM downloads the file itself. **From a file**: if the server has no internet access, your computer downloads the file, then press **Upload it to the server**.
3. **When to start**. **Now** or **At night**: a night update can be canceled on the same page before it starts.
4. Press **Update** or **Update at night**.

First the system makes a full backup and tries the update on it. People keep working. Then the CRM closes for a few minutes. Open tabs say that it is being updated, what was typed stays on the screen, and then the page carries on by itself. Does the number of records, requests or balances not match? The system brings back the previous version without you.

You can skip versions: from 1.2 the system goes straight to the latest one, even if its first number is different. Nothing has to be done on the server itself, a new version brings along everything it needs.

Want to know in advance how it will go? The page has **Only rehearse**: this does not change the live system. The mark **Fixes only** means you can install it calmly. **Needs attention**: read **To do** first.

Running requests, tables, permissions and money stay as they were. A process works the same way as on the day it was published.

## Where the system learns about new versions

Once a day it asks the project’s repository on GitHub whether something new is out. Nothing about your company goes there. The **Check** button asks right away. Another place is chosen at the bottom of the page, under **Where to learn about new versions**:

- **From GitHub, the project’s repository**: this is what everyone has until they change it;
- **From your own place**: your repository on GitHub or the file `versions.json` on your website. This is for those who release the CRM themselves;
- **From nowhere**: the system asks no one, you bring a new version with the **Upload release file** button.

Is the repository private? Then you need an access key:

1. In the same place open the line **Is the repository private? Enter an access key** and press “Create a key on GitHub”. On the GitHub page the owner, the term and the “Contents: Read-only” permission are already chosen.
2. Choose “Only select repositories”, pick the repository and press “Generate token”.
3. Copy the key and enter it in the CRM.

The key is stored encrypted and only goes to GitHub. It works for a year. When it expires, the CRM sends a notification: create a new one.

The system always checks the signature of the file, wherever it came from. It will not install someone else’s release.

## If there is no button

The reason is written on the page itself. There are three:

- the server has no `pg_dump` and `pg_restore`, or they are older than the database itself. Docker already has them; when you start from a folder, they are installed together with PostgreSQL;
- the CRM was started without the update service. Start it with `npm start`;
- the release file is built for Linux on an x86-64 processor, and your server has another one, for example ARM. Then you update the [Docker image](../docker.md): the system makes a backup and a rehearsal there too.

## Go back to the previous version

After an update a button to go back appears next to the version number, for example “Go back to version 1.2.0”. The system becomes what it was at the moment of the update. The window shows how many requests, records and transactions have appeared since: they stay only in a backup.

## Backups

A backup is made every night. It holds the database, the files and the key, so you cannot download it from here: the owner of the server takes it. Where it is kept is described in [Production server](../server.md) and [Docker on a server](../docker.md). The list shows whether it has been checked by restoring and whether it has gone to the second place. **Make a backup now** is handy before a big change. Put a backup from another server into the folder with backups: within 15 minutes it appears in the list.

**Restore** returns the whole system to the day of the backup. Do you need one deleted record or table? It is in the trash, there is no need to restore everything.

A backup doesn’t include sign-ins to WhatsApp, Telegram and Instagram [from a regular number or account](messengers.md). Have you moved to a new server or restored the system there? Install the program on the **Channels** page and sign in again: clients stay in their earlier conversations.

Neither a person nor an AI agent can delete the three latest good backups, the three latest scheduled ones and the backup of the previous version from the CRM. Anything else deleted here stays on the second place for another week.

## What you decide

Below the list are the **Update and backup rules**:

| Question | The usual answer |
|---|---|
| How often to check for new versions | Once a day |
| Install fixes without a person | No. New features are always installed by a person |
| At what hours to update and to back up | From 2 to 5 and from 3 to 6 |
| How long to keep backups | Daily ones 14 days, the first of each month half a year |
| Check a backup by restoring it | Every one |
| How long you can return to the previous version | 30 days |
| Who is told about new versions | Administrators |
| Who can restore the system and go back to a version | Only an administrator: previous roles and passwords come back together with the data |

## Suggestions

Everyone has a **Suggest something or report an error** button in the profile menu. What they write is read by your company’s administrator on the **Suggestions** tab: you can answer the author and mark what is done. Nothing goes to the developer by itself. If you want to share, export the chosen ones to a file: there are no names in it, but look through the screenshots yourself, they may show client data.
