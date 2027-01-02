# The first day

In an hour you can get from an empty system to the first process that people work with.

## 1. Sign in

On first launch the server prints the login `admin` and a temporary password. It is also in the file `admin.txt` in the data folder. Sign in and choose your own password.

## 2. Go through the wizard

The wizard opens by itself: **Let’s set up the system for you**. You can skip any step and return to it later: **Settings**, **Transfer and history**, **Continue initial setup**.

1. **Name and logo** appear on the sign-in screen, in the menu and in the browser tab.
2. **Currency and time zone**. Totals are counted in this currency. Other currencies will work too, but the main one cannot be changed after the first transactions. Reminders and deadlines follow the company clock.
3. **What you do**. Find your business with an ordinary word, such as “repair” or “shop”, or open a group that fits. The card shows which roles, tables and processes will appear, who it is for and what is not there. Press **View and install**: the system shows every change. **Turn on processes right away** is already ticked. Without it they stay drafts. If the template has ready records, such as services, you can add them right away too.
4. **First people**. Enter a name, choose a role and a team, and press **Create sign-in**. A card for this person appears in the “Employees” table right away. For the person in charge of a team keep **Leads this team** ticked: the team’s approvals and overdue tasks will go to them, not to you. The temporary password is shown once. **Copy all** takes the address, usernames and passwords, so hand them over straight away.

No template fits? Choose **Start with an empty system**: only what HR and finance cannot work without will remain, and you can take the processes you need [from the catalog](processes.md) one by one. You can install several templates too: they share clients, products and roles, so a second “Clients” table will not appear. At the end the wizard shows where to start: roles, tables, processes, or an AI agent that sets everything up from your description.

## 3. Protect your own sign-in

In your account, on the **Sign-in and security** tab, turn on the second step and save the backup codes. Add a second administrator: if one loses access, the other can help.

## 4. See it as an employee

Create a test employee with a manager role and sign in as them in another browser. They have their own menu, tables and processes. Permissions are changed on the **Roles** page and take effect at once.

## 5. Run the first process

Open **Processes**, choose any from the template and press **Dry run**: it goes through the steps without touching real data. Then run it for real and watch the task arrive.

## 6. Set up backups

Do not put this off. A backup is made every night by itself. You see it on the **Updates and backups** page, described [separately](updates.md). What is left for you is a second place, another disk or server: a broken disk takes away both the system and the backups next to it.

Did you install the CRM [with one command](../server.md)? The second place is named with a command too. Do you work in [Docker](../docker.md)? Take the `backups` folder away on a schedule.

Look at this page on the second day: a backup should already be in the list. It is not there? The same page says what is missing.

## What next

- Import clients from Excel: [Tables and fields](tables.md)
- Take a ready process from the catalog or build your own: [Processes](processes.md)
- Connect email and a Telegram bot: [Channels](channels.md)
- Connect the company’s WhatsApp, Telegram and Instagram: [which way to choose](messengers.md)
- Hand the setup over to an AI agent: [AI agents](../agents.md)
- Decide who may approve what for themselves: [Company rules](rules.md)
- Choose the first day of the week, the look of dates, the paper and the country of phone numbers: [Name, hours and the habits of your country](general.md)
