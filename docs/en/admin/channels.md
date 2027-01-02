# Email, Telegram and website

Everything clients write comes to the **Inbox**, and the reply goes back the same way. First open the **Inbox**, **Inbox settings** and choose the client table: the system will recognize people by phone and email.

A phone number or email hidden from a role in the client table is hidden from it in the Inbox too. A role that has no access to this table at all usually sees them, otherwise it is hard to tell who is writing. Don’t need that? Change it on the **Company rules** page.

## Email

**Settings**, **Email**, **Connect mailbox**. You need an address and a password. Gmail and many other services ask not for the usual password but for an **App password**: you create it in the mailbox’s security settings, the form tells you how. Press **Check**: the system sends a letter to itself and waits for it.

Outlook and Microsoft 365 cannot be connected: Microsoft no longer accepts passwords from mail programs.

- Old correspondence is not imported, receiving begins with new emails.
- A mailbox can be opened only to chosen roles or teams.
- Use a separate mailbox for campaigns: spam complaints will not hurt everyday correspondence.

## Telegram

1. In Telegram open @BotFather, send `/newbot` and copy the token.
2. **Settings**, **Telegram**, **Connect a bot**. Paste the token and choose who the bot is for: employees, a team or clients.
3. Employees link themselves in their account, on the **Notifications** tab.

In the bot an employee gets notifications, takes tasks, approves and fills in simple forms. A client writes to an open bot, and the message comes to the **Inbox**.

Messages pass through Telegram’s servers. So by default the bot writes only the gist and the request number, without amounts and names. It does not write personal and hidden fields, and payroll, hiring and permissions cannot be approved in Telegram until you allow it on the **Rules** page. The bot never writes passwords and secrets.

## Client portal

A client signs in with a code from an email or a message, without a password. They create requests, see their progress, the conversation and documents. On a phone the portal can be added to the home screen and opens with an icon of its own.

**Settings**, **Client portal and website**. The portal is off until you turn it on. Before that, decide:

- which table holds clients and how they sign in;
- whether to let in **Only invited people** or **Everyone who confirms an address**;
- which processes a client can start and what they see in each.

Use the client preview and check that nothing extra is visible.

## Chat and forms on your site

On the **Chat and forms on your site** tab enter the address of your site and copy one line of code into its pages. The chat and the form will not open on other sites. A form is an ordinary process that starts **From a link**.

To let a visitor choose a service or a flat from your table, allow it in the field itself: see [A catalogue of services in a form](../recipes/booking.md#a-catalogue-of-services-in-a-form-from-a-link).

## Numbers and accounts in messengers

**Settings**, **Channels**. Here you see all the numbers and accounts clients write to: who can use them, whether they work and how many messages are waiting to be sent.

- A number can be opened only to selected roles or teams. Even people who can see all of **Inbox** will not see the conversations of such a number. But a conversation passed to an employee opens to them in full. A process that starts with **A client wrote** and a webhook get messages from such a number only if they were published or set up by an administrator or by someone who can use the number. Is the process already published? The administrator only needs to change something in it, for example the name, and publish it again.
- If a number stops working, the administrator gets a notification. Messages wait in the queue and go out when the connection returns.
- **Pause sending** puts a number on hold: client messages arrive, replies wait. In the conversation, a note above the reply box says that sending is paused and why. An administrator turns it back on there or on the number’s card.
- A disconnected number stays on the same page, in the **Disconnected** section. **Restore** continues the same conversations.

Some channels write from an ordinary company account. Messengers block such a number for bulk mailings and messages to strangers, so these channels have their own rules:

- there are no bulk mailings through them, not even from a process;
- employees write first only if you have allowed it, and within a daily limit. A client who has been silent for a long time counts as new too: on the same page you decide how many days that is;
- processes and AI agents reply only if you have allowed it, and only to those who wrote within the last day;
- if too many messages are written in a minute, sending pauses and you get a notification. Replies that piled up while there was no connection or sending was paused go out in turn.

The same rules apply to the **Retry** button of a message that wasn’t sent.

### WhatsApp, Telegram and Instagram from a regular number and account

They’re connected on the same page: **Settings**, **Channels**. For WhatsApp it’s **From a regular number**, for Telegram **From a regular account, by QR code**, both with a code on the screen. For Instagram it’s **From a regular account, with a password**, where you sign in with a username and password. This is unofficial, and the messenger may block the number or the account. So the CRM first shows a warning and asks you to agree.

Every such connection has its own card. It shows whether it works and why not, who accepted the risk, and what to do with calls. The **Personal** button keeps conversations with family and friends only on the phone. The connection is kept by a separate third-party program: it’s installed and updated from the same page.

Risks, connecting, updates and what to do when it fails: [WhatsApp from a regular number](whatsapp.md), [Telegram from a regular account](telegram.md), [Instagram from a regular account](instagram.md).

### Official connections

WhatsApp and Instagram through Meta and a regular Telegram account through a bot haven’t been tested on live accounts yet, so the page usually doesn’t show them. An official number accepts ordinary replies only for some time after the client’s message; after that, and for the first message, you need a template approved by the messenger itself. [How the ways differ and how to show the official ones](messengers.md#official-connections).

## Making it easier to reply

On the **Rules** page decide for the whole company which key sends a reply and whether a sound plays when a client writes. This is the starting choice: every employee can change it for themselves. How filters, search, voice messages and passing conversations work: [Talking to clients](../staff/clients.md).

## Other channels

Telephony and other channels are connected with [modules](../modules.md) or through the [API](../api.md). There are no ready connections in the box: these services require your own contract and keys.
