# Instagram from a regular account

Clients write to the company’s Instagram Direct, and employees reply right in the **Inbox**. You don’t need a Meta app, its review or a professional account: you sign in with a username and password. The phone keeps working, and there’s no time limit for replies. But Instagram forbids this and may block the account forever.

There’s also an [official way, through Meta](messengers.md#instagram-through-meta). It’s allowed, but you can only reply within 24 hours and your app has to be reviewed.

## What you’re risking

- The program signs in to the account as if it were the Instagram app on a Google Pixel 8 Pro phone. Instagram’s rules forbid this. The account may be blocked forever, and we won’t be able to get it back. Don’t connect the page your whole business depends on.
- You enter the username and password in the CRM. The password goes to Instagram and isn’t saved anywhere. The sign-in key is kept by the program on your server.
- The first message from a new person may not arrive. Instagram puts such messages into “Requests”, and the program doesn’t always see them: in our trials one out of two came at once. The same person’s next messages did arrive. [What to do about it](instagram.md#requests).
- From the minute you connect, all direct chats come to the Inbox. Groups and old conversations aren’t taken.
- When an employee replies, the client sees that their messages were read. This can’t be turned off.

To make the account last longer, reply to those who wrote first, don’t send the same text to strangers and don’t connect an account you’ve just created. Nobody can send bulk messages through it in the CRM, not even processes.

On a live account we’ve tested signing in without extra questions, messages, files, calls and a reply to a story. Codes, confirmation on the phone, refusals and everything else have only been tested on a fake service.

If in doubt, ask a lawyer: your company is responsible for conversations with clients and for storing them.

## What you need

- A server where the CRM was installed with the [install command](../server.md), or [Docker](../docker.md). This way doesn’t work if the CRM runs from a folder or on Windows: instead of a button you’ll see why.
- An Intel or AMD processor (x86-64). This connection hasn’t been tested on ARM servers yet, so the CRM won’t offer it there.
- Free memory. The bridge program, together with the process that watches over it, usually needs 80–120 MB, but it can take up to 400: check that this much is free.
- Internet access on the server. Instagram itself must be reachable from it.
- The username and password of the account and the phone where it’s open. Not sure about the password? Check it in the app first.

You don’t need any keys or an app of your own.

## Connect

1. **Settings**, **Channels**, Instagram. Click **Connect** next to **From a regular account, with a password**. It says **Coming soon** instead of the button? Then there’s no verified program for this server yet.
2. Read the warning and agree. The CRM remembers who agreed and when, and won’t ask again even if you continue tomorrow.
3. Name the connection and choose who can open it. Administrators see everything anyway, so choose the role that replies to clients: other employees won’t see the conversations.
4. **Install**. The CRM downloads the bridge program, compares it with the verified one and starts it. It usually takes a couple of minutes, and you can close the window.
5. Enter the @usernames of people you don’t want to take, such as family and friends. Click **Next**.
6. Enter the account’s @username or email and the password, and click **Continue**. Use the username from the address of your page, for example `romashka_shop`: the shop’s name or a phone number won’t work. The answer sometimes takes a minute or longer, don’t close the window meanwhile.
7. Instagram may let you in at once or ask for something else. The CRM shows its question on the same screen.

### What Instagram may ask

- A code from an SMS, an email, WhatsApp or an authentication app. The code didn’t come or didn’t fit: enter a new one or click **Another method**.
- Confirmation on the phone. Open Instagram on the phone and confirm. It will mention a Google Pixel 8 Pro, and the city may be unfamiliar: that’s your server. The CRM notices the answer by itself.
- Where to send the code or which account to connect, if there are several.
- Characters from a picture. Can’t make them out: click **Listen** if the button is there.

You may see a question or a button in the service’s own words, which the CRM doesn’t know yet.

You have about 25 minutes for the whole sign-in. An accidental click outside the window won’t interrupt it. If you close the window with the cross, the CRM asks whether to stop signing in: you’d have to start over.

### Don’t try many times in a row

Instagram takes frequent failed sign-ins for a break-in. That’s why the CRM closes the sign-in for an hour after three refusals, and after the very first one if Instagram asks you to wait or to confirm the account. A sign-in you stopped after the password had gone out counts too. The time is shared by all Instagram accounts in the CRM, and it’s shown in the window and on the card. While you wait, open the account on the phone: most often there’s already a request to confirm that it’s you.

### Signed in

Ask someone to write to the account, and the conversation appears in the **Inbox**. In Instagram on the phone, a Google Pixel 8 Pro appears in the “Where you’re logged in” list. That is the CRM: don’t log out of that device, or it will be disconnected.

You can connect several accounts, they share one program.

## Requests

When someone you haven’t talked to before writes, Instagram puts their message into “Requests”. The program doesn’t always find out. The very first message may stay only on the phone until the person writes again. No setting prevents this, so:

- Open “Requests” on the phone once a day. This is the most reliable way. Once you’ve replied from there, the rest of the conversation comes to the CRM.
- Did the CRM notice that a message may be missing? The line “It looks like someone new wrote on Instagram” appears in the Inbox and on the account’s card. Employees who can open the account and the person who connected it get a notification. Other administrators only see the line. When you’ve looked on the phone, click **Checked on the phone**, and the line goes away for everyone.
- The connection was interrupted, or the server was off? Look into “Requests” too: these messages don’t come later by themselves.

Instagram can also hide requests: “Hidden Words” and “Limits” in its settings do that. The CRM doesn’t see hidden requests and won’t warn you about them. It also won’t warn you when the latest chat in “Requests” is a personal one or a group. Check that nothing extra is turned on there. The names may differ slightly in your version of the app.

### Get the conversation

Do you see a message on the phone that isn’t in the CRM? The **Get the conversation** button is above the list of conversations and on the account’s card.

1. Enter the person’s @username or a link to their page. You can see it in “Requests”. Don’t have the phone? Ask whoever has it to send you the @username. If there are several accounts, choose the one they wrote to.
2. Click **Find and get**. The CRM finds the person and takes the latest messages, but nothing from before you connected the account.

The person won’t know about it, and the request stays unaccepted. You can search once every 10 seconds and no more than 20 times a day: Instagram would take more for a mailing. If Instagram itself asks you to wait, the CRM pauses both searching and sending from this account for a while. The chat is already in the CRM, but the message isn’t there? It can’t be fetched, it stayed on the phone.

The audit log shows who got a conversation and who clicked **Checked on the phone**.

## How to use it

The conversation looks like any other, with “unofficial” next to the channel.

- The **Request** mark is on a chat that hasn’t been accepted yet. Reply, and it will be accepted. Until then, the person doesn’t see that the message was read.
- One message can have up to 1,000 characters. The count is shown under the field. It came out longer: the CRM offers to send it in parts.
- Instagram has no captions for files, so a file and the text go as separate messages. If there’s no chat with the person yet, the first message can only be text.
- A file can be up to 25 MB.
- A voice message recorded in some browsers reaches the client as a file. The CRM warns you before you record.
- A message can be edited for 15 minutes and no more than five times. Deleted it here? It disappears for both sides, and there’s no time limit.
- Instagram doesn’t say whether a message was delivered: “sent” is followed by “read”.
- A reply to your story, a mention, and other people’s posts and reels are labeled, with an **Open in Instagram** link next to them. If you open someone’s story, its author may see it.
- Someone replied from the phone? The message appears in the CRM marked **From the phone**, and the conversation stops waiting for a reply. An automatic reply the phone sent by itself within a couple of seconds doesn’t count as an answer.
- A client calls: a record stays in the conversation. You can only answer the call on the phone.
- View-once photos are opened on the phone. A message that disappeared in Instagram is deleted in the CRM too.

An employee doesn’t see a conversation that an administrator or a coworker has taken, even if the account is open to them. Usually a role sees its own conversations and the ones nobody has taken. Need more? That’s the [role’s access](people.md) to the Inbox.

The **Edit** button on the account’s card:

| Setting | At first | Can be |
|---|---|---|
| Who sees the conversations | Whoever you chose when connecting | Roles, teams or everyone who has the Inbox |
| Write first | Not allowed | Allowed for employees. The limit is 5 new people a day, and you can change it |
| Processes and AI agents reply | No | Allowed, and only to those who wrote in the last 24 hours |
| When the client sees their message as read | When they get a reply | When the conversation is opened |
| Calls | Record and wait for a reply | Only record, or don’t show |

### Write first

Allowed writing first? The **Write** button appears on the client’s card. Instagram doesn’t know phone numbers, so the CRM looks for the person only by the @username in their row. Choose this field in the **Inbox**, **Inbox settings**, **Handle**. A link to the person’s page also works.

There’s one handle field for all messengers. The CRM offers a plain @username to both Telegram and Instagram, and a link only to its own messenger.

The message goes to that person’s “Requests”, so they won’t see it right away. Writing to strangers is what Instagram blocks for fastest: write to those who expect it.

## Personal chats

The **Personal** button on the account’s card: enter the person’s @username, and their new messages will stay only on the phone. If a conversation has already come in, the CRM asks whether to delete or keep it. There’s no contact list here: the program doesn’t get one.

The chat still appeared? Remove it from the conversation itself: the menu, **Remove from the CRM and stop taking**. Changed your mind? **Take again** in the same list.

## The bridge program

The connection is kept by a separate program, [mautrix-instagram](https://github.com/mautrix/meta). It’s someone else’s work under the AGPL-3.0 license, and its authors aren’t connected with us or with Meta. It isn’t part of the CRM: your server downloads it from its authors and doesn’t change it. It runs as its own user and can’t see the company’s files or the database password. If it breaks, the rest of the CRM keeps working.

You can restart a running Instagram program no more than once an hour: every start means new requests to Instagram, and it doesn’t forgive frequent ones. If the program has crashed, you don’t have to wait.

Which version the CRM installs, how it’s updated and how to go back is the same for all bridges: [program updates](whatsapp.md#updates). Each messenger has its own program. If one is already installed, the CRM shows how much memory is free before you install the next.

Account sign-ins aren’t included in a [backup](updates.md), only the conversations are. After you move to another server, install the program and sign in again: clients stay in the same conversations. Look at the “Requests” from the time of the move on the phone.

## Disconnect

Click **Disconnect** on the account’s card. The CRM signs out of the account, the conversations stay. Then check the phone: “Settings”, “Accounts Center”, “Password and security”, “Where you’re logged in”. If a Google Pixel 8 Pro is still there, select it and log out.

You can bring the account back on the same page, in the **Disconnected** section: sign in again, and the conversations continue. No more accounts? **Remove the program** deletes it and its data from the server.

## If it doesn’t work

The reason is on the card or in the sign-in window. For anything serious, the administrator gets a notification. Meanwhile, replies wait in the queue.

| What it says | What to do |
|---|---|
| Instagram did not accept the username or password | Sign in with them in the app on the phone. Forgot the password: reset it there. Then enter it in the CRM |
| Instagram asks you to confirm that it is you | Open the app on the phone, do what it asks and sign in again |
| Instagram asks for a check that cannot be passed from the CRM | Sign in to the app on the phone and try again in a day. It keeps happening: this account can’t be connected this way |
| The CRM makes no new attempts until the time shown | Wait. There’s no way around it, and you don’t need one: the next refusal could cost you the account |
| Instagram asks you to wait | Usually it’s a few hours. Don’t click many times in a row |
| Instagram did not answer in time, and it is not known whether the CRM has signed in | Wait a minute. If the account doesn’t connect by itself, look at “Where you’re logged in” on the phone, and only then try again |
| The account is already connected officially | Every message would come twice. Disconnect that connection: **Edit** on its card, then **Disconnect** at the bottom of the window. Then sign in again |
| The bridge program didn’t install | Wait a minute and try again. Didn’t help: check that the server has enough free memory and open the log: `sudo crm logs main ig`, in Docker `docker compose logs crm`. The reason is in the last lines |
| **The connection is coming back** | Nothing: it usually takes seconds. If it isn’t back in 15 minutes, you’ll get a notification |
| **Sign in again** | The CRM’s session was ended on the phone, the password was changed, or Instagram closed it. The button on the card, and the username with the password again |
| **The account is restricted** | Open the app on the phone: it says what to do. It asks to confirm the account: confirm it, you don’t have to sign in again, the CRM checks by itself |
| Instagram asks you to send less often | Nothing: replies go by themselves at the time shown. It happens every day? Write less often |
| It is not known whether a message got through | Look on the phone. It didn’t: **Retry** |
| **The bridge program isn’t running** | **Restart** on the program’s card. Didn’t help: `sudo crm bridge main ig` on the server and `sudo crm logs main ig`. Docker doesn’t have these commands, the log is in `docker compose logs crm` |
| The server can’t reach GitHub | Download the file from the [authors’ page](https://github.com/mautrix/meta/releases) and [install it with a command](../server.md#messenger-bridges). In Docker you [put the file into the data folder](../docker.md#a-bridge-without-access-to-github) and press the same button |

## If you need to forbid this

The owner of the server can close unofficial connections: [`CRM_MESSENGERS=official`](messengers.md#keep-only-the-official-ways).

## AI agent and configuration file

The account, its access and its rules are in the `channels` part, the `instagram_bridge` channel. After a transfer to another system, you sign in to the account again: there’s no password in the configuration file.

An agent sees the accounts with the `messengers.numbers` operation and the program with `bridges.state`. It can install and update the program after you confirm. The username, the password and the codes stay with a person.
