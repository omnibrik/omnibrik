# What's new

This is written for the people who work with CRM, not for programmers. The same words are shown in the settings before an update.

A version number has three parts. The third one grows: fixes, install them without a second thought. The second one grows: there are new features. The first one grows: the version needs attention, read the “To do” section.

## 1.5.0, 2027-01-02

Clients write to a regular WhatsApp number or to a Telegram or Instagram account, and you reply right in the CRM, in the Inbox. The connection is unofficial: the messenger may block the number or the account. That’s why the CRM first shows a warning and asks you to agree.

### New
- WhatsApp, Telegram and Instagram from the company’s regular numbers and accounts. You sign in to WhatsApp and Telegram with a code on the screen, like on a computer, and to Instagram with a username and password. The phone keeps working, and replies from it are visible in the conversation too. Connect them here: “Settings”, “Channels”.
- What you’re risking. WhatsApp and Instagram don’t allow this kind of connection. Telegram accepts third-party programs but watches them more closely. The number or the account may be blocked forever, and we won’t be able to get it back. Connect a work one that your company is ready to lose.
- Nobody can send bulk messages through these numbers and accounts, not even processes. Writing first is off until you allow it, and then there is a daily limit. Processes and AI agents also reply only if you allow it, and only to those who wrote within the last 24 hours.
- You choose which roles and teams can open each number. Groups and old conversations don’t get into the CRM. You can leave out chats with family and friends too: enter them before you sign in, or remove them later with the “Personal” button.
- The connection is kept by a separate third-party program, a bridge. You install it with a button: the server downloads it from its authors and compares it with the version we have checked. Each messenger has its own program. It usually needs about 100 MB of memory but can take up to 400. You update it with a button too, and if the new one doesn’t work, the previous one comes back.
- A bridge works on a server where the CRM was installed with one command, and in Docker. It needs an Intel or AMD processor. If the CRM runs from your own folder or on Windows, a bridge can’t be installed: instead of the button you’ll see why.
- Telegram needs two keys, App api_id and App api_hash. Every company gets its own on the Telegram website. It’s free, and the CRM shows what to press step by step.
- In Instagram the first message from a new person sometimes doesn’t reach the CRM and stays on the phone, in “Requests”. Look there once a day. If the CRM notices a missing message it warns you, but it doesn’t always notice. The “Get the conversation” button takes the latest messages by the person’s @username.
- You can correct a sent message or delete it for the client while the messenger itself allows it, and react to what the client wrote. This works in WhatsApp, Telegram and Instagram, and in the Telegram bot too. The website chat and the client portal have no reactions, and emails can’t be changed.
- In WhatsApp, Telegram and Instagram you can see that a message was read and that the client is typing. Clients also see that you have read their messages once you reply. Calls are noted in the conversation, and they can only be answered on the phone.
- You can reply by voice: record a message with the microphone button, listen to it and send it. For this the CRM address has to start with https. Pictures open full screen and you can go through them, and videos play right in the conversation.
- Channels now have color logos, so you can see at once where a client is writing from.
- What’s new is shown in bold, and every employee has their own count: it includes your conversations and those nobody has taken. The number is in the menu. Want to come back to a conversation later? “Mark as unread”.
- Search looks in closed conversations too and opens a conversation right at the message it found. The “Filter” button is next to it: by channel, number and employee, unread only or those with an unsent message.
- You can insert a saved reply from the keyboard: type “/” and a word from it. Everyone chooses for themselves what sends a reply, Enter or Ctrl + Enter: Inbox, the “Sound and keys” button.
- Passing a conversation on? Leave a note for your coworker. The client won’t see it.
- Next to the conversation you see the client’s other requests too, and what is linked to them in the rest of the tables, for example deals. And when you merge two conversations with the same person, you can merge the client records at once.
- You can pause sending through a number, and replies will wait. Above the reply box it says that sending is paused and why. If too many messages are written within a minute, the CRM pauses it by itself and notifies the administrator. Replies that have piled up go out in turn.
- A process started by another service understands messages from a shop or a website form as they are. Catch one sample and choose what goes where. You can skip messages you don’t need, keep repeats from starting a second request and check the sender. The log shows what came and what was not accepted. There is an example in the help: “Orders from an online shop”.

### Changed
- There is a sound when a client writes. It is heard by whoever handles the conversation or, if nobody has taken it, by everyone who can open it. To turn it off for yourself: Inbox, the “Sound and keys” button. To turn it off for the whole company: “Settings”, “Rules”.

### To do
- Does your CRM run in Docker, and do you need WhatsApp, Telegram or Instagram? After the update build the image again once, in the folder with `compose.yml`: `git pull`, `docker compose build --pull` and `docker compose up -d`. Your data stays in place. If your database password is still the one from the example, change it first: the help explains how, on the page “Docker on a server”. Everyone else doesn’t need to do anything.

### Fixed
- Phone numbers and emails hidden from a role in the client table were visible to it in the Inbox. Now they are hidden there too. A role that has no access to the client table at all still sees them: otherwise it’s impossible to tell who is writing. You can change this here: “Settings”, “Rules”.
- If a reply to a client was not sent, the conversation still disappeared from the “Unanswered” tab. Now it goes back there.
- An employee allowed to change settings could point someone else’s webhook, with data closed to them, to their own address. This is no longer possible.

## 1.4.0, 2027-01-02

You no longer have to start from scratch. The system now has two catalogs: whole ready-made businesses and single processes. Pick the closest one and adjust it to your needs.

### New
- Business catalog: salon, dental clinic, medical center, vet clinic, fitness, schools and courses, sales department, shop, wholesale, real estate, rentals and guest houses, equipment rental, renovation, custom furniture, car service, repair center, freight, travel, events, agency, accounting, lawyers, recruitment and more. Each one brings roles, tables, processes, reports and a menu for every role. Search with everyday words such as “nails” or “tire shop”. Before installing you see what will appear and what the template doesn’t have. Find it in “Settings”, “Templates”.
- Process catalog: “Processes”, “Create process”, “From the catalog”. It has about two hundred ready-made processes: time-off request, payment approval, payment reminder, return, hiring. A process recognizes your tables and roles, asks for your numbers and appears as a draft.
- You can install several templates. They share clients, products and roles, so you won’t get a second “Clients” table.
- Bookings take the service into account: how long it lasts and who provides it. Clients choose the service, the person and the time by link, without a CRM account.
- Bookings for several days: apartments, rooms, equipment. The system won’t give the same days to two people.
- A process can record time off, and a person can have several periods. Tasks, shifts and client bookings take it into account right away.
- A template can be installed with examples: services, products, stages. You can edit or delete them.
- An “Employee” field can be marked “This person owns the record”: whoever is chosen sees it among their own. A process can also hand out records by itself, for example new requests to managers in turn.
- Time limits in processes can count only business hours or shift hours.
- Emails and messages to clients have a “Failed” branch: the process decides what to do when there is no address to write to.
- The calendar has become a workplace. “Day” shows hours with a column for every person or bay, “Week” shows seven days, and “Booking grid” puts apartments or items against days. Move bookings with the mouse, or press a free spot to book a client with the time and the person already filled in. On a phone the day is a list.
- You can put a calendar on any page and choose how it opens and which process a free spot starts.
- Reports and table views can look ahead with the “Next days” period, for example bookings for the week.
- The “Transaction” step can record money on the day you need, not only today.
- Before offboarding someone you see how many bookings and lessons they still have, so you can hand them over in time.
- The help has a new page, “Ready-made businesses and processes”, with everything in both catalogs.

### Changed
- The project is now called Omnibrik CRM and has a new address: github.com/omnibrik/omnibrik-crm. You don’t need to do anything, updates keep coming from the old one too.
- The earlier “Workshop and rental”, “P2P and currency exchange” and “Subscriptions” templates are no longer shown in the catalog: new ones replace them. If you already have such a template, it works as before and stays in the list.
- “Processes” is easier to read: those started by people come first, and those that start on their own are gathered in one line below.
- A commission rule from a template comes without a percentage. Nothing is accrued to anyone until you enter it and turn the rule on.

### Fixed
- In forms, documents and exchange rates “today” followed Greenwich time, so at night and early in the morning it showed yesterday. Now your company’s time zone is used everywhere.
- If a process and a commission rule pay the same person for the same thing, the system warns you before publishing.
- A long start condition no longer spills out of the “Start” block in the process diagram.

## 1.3.0, 2026-12-31

The project is open: anyone can install the CRM. And inside there are themes now, so everyone chooses their own look.

### New
- Five new themes: Cards, Pastel, Neon, Indigo and Ruby. Each has a light and a dark version. The present look is called Classic, and everyone keeps it until you choose another one.
- An administrator chooses the company theme: Settings, Appearance. The accent color and the list of themes employees can choose for themselves are there too.
- Every employee can choose their own theme and color: the menu under their name, Appearance. Nothing changes for the others. You can turn this off in Settings, My account.
- Pages for clients are shown in the company theme. Don’t want that? Turn it off at the bottom of the Appearance page.

### Changed
- The accent color has moved from System to the Appearance page.
- The license is Elastic License 2.0. Anyone may install the CRM for their own company for free, with any number of people, and change it. Only the owner of the project and its partners may offer it to others as an online service. More on the page “The license in plain words” in the help.
- The project’s repository on GitHub is public. The CRM learns about new versions without an access key. Did you enter one before? It will not get in the way of updates, even after it expires. You can remove it here: Settings, Updates and backups, at the bottom of the page.
- To install the CRM on your own server you no longer have to carry the release file there by hand: the help has a command that downloads it right on the server.

### Fixed
- The help for Docker named commands that did not bring fresh PostgreSQL and a fresh system inside the image. Now it names the right ones.
- The glob library is updated: a vulnerability was found in the previous version. The CRM was not affected by it.

## 1.2.0, 2026-12-30

Updates at the press of a button and nightly backups now work in Docker and when the CRM is started from your own folder too, and the CRM finds new versions on GitHub by itself.

### New
- A notification and the line “Update to …” in the menu tell you about a new version. The window shows what is new and what you need to do. There you also choose where to get the file and when to start: now or at night.
- The CRM downloads the file of a new version from GitHub by itself. Your server has no internet access? Download the file to your computer and upload it right in the window: a progress bar shows how much has been sent.
- In Docker and when started from your own folder there are now nightly backups with a check, updates at the press of a button and a way back to the previous version. Before, only a server installed with one command had this.
- To bring a backup from another server, put it into the folder with backups. It appears in the list, and a button restores the whole system from it.
- New versions can come from your own GitHub repository, a private one too, or from your website.
- Omnibrik has a logo. It stands in the menu, on the sign-in screen, in the browser tab and on the phone icon until your company sets its own.

### Changed
- Once a day the CRM asks the project’s repository on GitHub whether a new version is out. Nothing about your company goes there. To turn it off: Settings, Updates and backups, “From nowhere” at the bottom of the page.
- The command `npm start` runs the CRM together with the service for updates and backups.
- An older program does not start on a database that a newer one has already worked with: before, it could quietly damage the data.

### To do
- Docker and starting from your own folder: move to this version by hand once, in the same folder. For Docker it is `git pull`, `docker compose build` and `docker compose up -d`. After that the button does it. On a server installed with one command the button works already.
- Check the next day that a backup has appeared: Settings, Updates and backups. In Docker the backups are in the `backups` folder next to `compose.yml`. Take them to another computer: a broken disk takes away both the system and the backups.

### Fixed
- While the CRM was being updated, open tabs said “No connection”. Now they say that an update is going on and then carry on by themselves.
- The one-command installation on a clean Ubuntu stopped at the database. If this happened to you, run the script from the file of this version: it repairs what the last attempt left behind and gets to the end.
- An update or a restore was called off if the first administrator had not changed the temporary password yet.

## 1.1.0, 2026-12-30

### New
- A word in a table can have a link behind it: the table shows a name, and a click opens the page. Turn it on in the field window, in the list “What clicking the value opens”.
- Links behind words are carried over from Excel and Google Sheets and stay links when you export to Excel.
- An address in a “Link” field opens right from the table.

### Changed
- The project has a name: Omnibrik CRM. Your company still sets a name and a logo of its own. If you have not set them yet, the menu and the sign-in screen now say Omnibrik instead of CRM.

### Fixed
- The answer “Include in totals below the table” of a rollup field was reset when the fields of the linked table changed.
- When importing a file, some messages and the “Yes” and “No” from Excel stayed in Russian even for a person working in English.

## 1.0.1, 2026-12-30

### Changed
- The reason for a fault is shown in Settings, Server and storage: what the program was doing, why it failed and how many times. The list can be copied and sent to the developer. The administrator is notified about a new fault.
- The file `secret.key` on the server has changed: the settings pages open, the system says which password to enter again and accepts the new one.

### Fixed
- AI inside the CRM, the shift schedule, People and reports by day did not open on Ubuntu and Debian if the company had one of 18 time zones: Kyiv, Kolkata, Kathmandu, Ho Chi Minh City, Buenos Aires and others. If the database on the server doesn’t know the company’s time zone, everything opens, and Server and storage says what to install.
- AI spending for past months was counted with a shift of one day if the company’s clock differs from Greenwich.
- An unreadable AI key stopped setting up through an AI agent and publishing processes, even when AI inside the CRM was off.

## 1.0.0, 2026-12-29

The first version that you install on your own server with one command and then update from the settings.

### New
- Tables with fields, formulas, boards and calendars, import from Excel and duplicate search.
- Processes: tasks, approvals, conditions, waiting, documents, requests to other services. A request that has started runs to the end on the version of the process it started with.
- Roles and permissions down to a single record and field, a second sign-in step, an audit log.
- Finance: accounts, currencies, budget, payroll runs and commissions.
- Talking to clients: email, Telegram, website chat, a client portal and booking by link.
- AI agent connections, an API and modules.
- Updates from the settings: the system makes a backup, rehearses the update on it, checks the result and returns to the previous version by itself if something does not match.
- Backups every day. A backup is checked by restoring it, not just by looking for the file.
- The “Suggest something or report an error” button in the profile menu. Only your administrator sees what is written.

### To do
- Set a second place for backups: another disk or another server. While backups sit next to the system, a broken disk takes them too.
