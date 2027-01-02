# WhatsApp from a regular number

Clients write to a regular WhatsApp number that lives on your phone, and employees reply right in the **Inbox**. The phone keeps working, you don’t pay Meta, and there’s no time limit for replies. But WhatsApp doesn’t allow this.

There’s also an [official way](messengers.md#official-connections): it costs money, the number leaves the app on the phone, and we haven’t tested it on live numbers yet.

## What you’re risking

- WhatsApp may restrict or block the number forever, and we won’t be able to get it back. Connect a work number that you are ready to lose.
- From the minute you connect, all direct chats of this number come to the Inbox. Groups, statuses, channels and old conversations aren’t taken.
- Codes from banks and services may come to this number. Open it only to those who may see them.
- A few minutes after you sign in, the CRM gets the phone’s contacts: names and numbers. It uses them to name those who write. Photos aren’t stored. The program also sees the names of people from your groups, but the CRM erases them within 10 minutes.
- When an employee replies, the client sees that their messages were read. This can’t be turned off.
- The phone has to go online at least once every two weeks, or WhatsApp will disconnect the CRM.

To make the number last longer, reply to those who wrote first, don’t send the same text to strangers and don’t connect a number you’ve just bought. Nobody can send bulk messages through such a number, not even processes.

If in doubt, ask a lawyer: your company is responsible for conversations with clients and for storing them.

## What you need

- A server where the CRM was installed with the [install command](../server.md), or [Docker](../docker.md). This way doesn’t work if the CRM runs from a folder or on Windows: instead of a button you’ll see why.
- An Intel or AMD processor (x86-64). This connection hasn’t been tested on ARM servers yet, so the CRM won’t offer it there.
- Free memory. The bridge program, together with the process that watches over it, usually needs 100 MB, but it can take up to 400: check that this much is free.
- Internet access on the server.
- The phone with this number and a second screen, for example a computer: the code is scanned with the phone’s camera.

## Connect

1. **Settings**, **Channels**, WhatsApp. Click **Connect** next to **From a regular number**. It says **Coming soon** instead of the button? Then there’s no verified program for this server yet.
2. Read the warning and agree. The CRM remembers who agreed and when, and won’t ask again even if you continue tomorrow.
3. Name the number and choose who can open it. Nobody else sees the conversations, even if they can see the whole Inbox. Administrators see everything anyway, so choose the role that replies to clients: it needs access to the Inbox. Passed a conversation to a coworker who can’t open the number? They see that conversation in full, and the CRM warns about it before you pass it.
4. **Install**. The CRM downloads the bridge program, compares it with the verified one and starts it. It usually takes a couple of minutes, and you can close the window.
5. Enter personal numbers that you don’t want to take and click **Show the code**.
6. In WhatsApp on the phone, open “Linked devices”, “Link a device” and point the camera. The code changes by itself: the first one lives for a minute, the next five for 20 seconds each.

Done: ask someone to write to the number, and the conversation appears in the **Inbox**. You can connect several numbers, they share one bridge program.

We don’t offer sign-in with a code sent to the phone number: there the program introduces itself as another browser.

## How to use it

The conversation looks like any other, with “unofficial” next to the channel.

- Text, files, voice messages, replies to a particular message, reactions, editing (15 minutes) and deleting (two days) work in both directions. You can see that a message was delivered and read.
- Someone replied from the phone? The message appears in the CRM marked **From the phone**, and the conversation stops waiting for a reply. An automatic reply the phone sent by itself within a couple of seconds doesn’t count as an answer.
- A client calls: a record stays in the conversation. You can only answer the call on the phone. WhatsApp doesn’t say how the call ended. So the record says “How it ended is unknown”, and it’s better to call back if nobody on your side answered it.
- View-once photos and videos can be seen only on the phone, the CRM keeps a mark.
- **Not confirmed** means that WhatsApp didn’t say whether the message got through. Click **Retry**: if it did, the client won’t get a second one.

An employee doesn’t see a conversation that an administrator or a coworker has taken, even if the number is open to them. Usually a role sees its own conversations and the ones nobody has taken. Need more? That’s the [role’s access](people.md) to the Inbox.

The **Edit** button on the number’s card:

| Setting | At first | Can be |
|---|---|---|
| Who sees the conversations | Whoever you chose when connecting | Roles, teams or everyone who has the Inbox |
| Write first | Not allowed | Allowed for employees, up to a daily limit |
| Processes and AI agents reply | No | Allowed, and only to those who wrote in the last 24 hours |
| When the client sees their message as read | When they get a reply | When the conversation is opened |
| Disappearing messages | Deleted in the CRM too | Kept. Check whether the law of your country allows this |
| Calls | Record and wait for a reply | Only record, or don’t show |

## Personal chats

The **Personal** button on the number’s card: find the person in the phone’s contacts or enter a number. Their new messages will stay only on the phone. If a conversation has already come in, the CRM asks whether to delete or keep it. You can’t reply in a kept one any more: the reason is shown instead of the reply box.

You can do the same from the conversation: the menu, **Remove from the CRM and stop taking**. Changed your mind? **Take again** in the same list.

WhatsApp doesn’t always name the other person’s number. So a chat with someone whose number you entered in advance may still appear. Remove it with the button, and it won’t come back.

## The bridge program

The connection to WhatsApp is kept by a separate program, [mautrix-whatsapp](https://github.com/mautrix/whatsapp). It’s someone else’s work under the AGPL-3.0 license, and its authors aren’t connected with us or with WhatsApp. It isn’t part of the CRM: your server downloads it from its authors and doesn’t change it. The name, version, license and source code of that version are shown on the program’s card.

It runs as its own user and can’t see the company’s files, the encryption key or the database password. If it breaks, the rest of the CRM keeps working.

- The CRM was installed on Ubuntu with one command: the database and the internal network are closed to it too.
- The CRM runs in Docker: it shares a network with the CRM and the database, and there is nothing to close it with. That’s why it can’t be installed with the database password from the example. [Change the password](../docker.md#change-the-database-password) first.

### Updates

WhatsApp changes, and the authors release a new version about once a month. The CRM doesn’t install the newest one, it installs the latest one that our project has verified. The list of such versions is signed, and the CRM takes it from the same place as its own updates. Nothing about the company is sent.

- A verified version is out: administrators get a notification, and **Update** appears on the card. The connection is interrupted for a couple of minutes, the rest of the CRM keeps working.
- Before an update, the server saves the program and its data. If the new one doesn’t start or the numbers don’t come back online, the server restores the previous one by itself.
- Don’t like the new one? Go back to the previous version on the same card.
- Don’t want to click? Turn on the rule “Update the bridge program without a person?” at the very bottom of the page. The update then runs during the hours chosen for updates.
- The CRM warns all administrators about an urgent version and about an installed one that turned out to have a problem.

Don’t put updates off for too long: one day WhatsApp will stop accepting the old version.

Numbers aren’t included in a [backup](updates.md), only the conversations are. After you move to another server, install the program and sign in to the number again: clients stay in the same conversations.

## Disconnect

Click **Disconnect** on the number’s card. The CRM signs out of the number, the conversations stay. Then check the phone: WhatsApp, “Linked devices”. If “Omnibrik CRM” is still there, tap it and log out. The service doesn’t always confirm the sign-out, so the phone has the last word.

You can bring the number back on the same page, in the **Disconnected** section below the bridge program: show the code again, and the conversations continue. Made a new connection for this number? The old conversations move to it, but only those who could see them before will see them. The **Edit** button decides who else can.

No more numbers? **Remove the program** deletes it and its data from the server.

## If it doesn’t work

The reason is on the card. For anything serious, the administrator gets a notification. Meanwhile, replies wait in the queue.

| What it says | What to do |
|---|---|
| **The connection is coming back** | Nothing: it usually takes seconds. If it isn’t back in 15 minutes, you’ll get a notification. Check the internet on the server and on the phone |
| **Sign in again** | The button on the card, and the code again. This happens if the CRM was removed from “Linked devices” or the phone was offline for a long time. Look at the messages from the gap on the phone |
| **The number is restricted** | Open WhatsApp on the phone: it says for how long. Don’t write through the CRM until then. Blocked completely? Contact WhatsApp support from the app |
| **The bridge program isn’t running** | **Restart** on the program’s card. Didn’t help: `sudo crm bridge main wa` on the server and `sudo crm logs main wa`. Docker doesn’t have these commands, the log is in `docker compose logs crm` |
| The bridge program didn’t install | Wait a minute and try again. Didn’t help: check that the server has enough free memory and open the log: `sudo crm logs main wa`, in Docker `docker compose logs crm`. The reason is in the last lines |
| **Closed on this server** | The owner of the server left only official connections. You can disconnect the number and remove the program, nothing else will work |
| It asks to change the database password | This happens in Docker: [how to change it](../docker.md#change-the-database-password) |
| The codes ran out and you couldn’t sign in | Show the code again. If it fails for every number, WhatsApp may have changed the sign-in. Check whether there’s a new version of the program |
| WhatsApp asks for a passkey | Such a number can’t be connected this way. Use another one |
| The CRM didn’t respond for more than 15 minutes | Some messages from that time may not have arrived. Look at the latest chats on the phone |
| The server can’t reach GitHub | Download the file from the [authors’ page](https://github.com/mautrix/whatsapp/releases) and [install it with a command](../server.md#messenger-bridges). In Docker you [put the file into the data folder](../docker.md#a-bridge-without-access-to-github) and press the same button |

## If you need to forbid this

The owner of the server can leave only official connections: [`CRM_MESSENGERS=official`](messengers.md#keep-only-the-official-ways).

## AI agent and configuration file

The number, its access and its rules are in the `channels` part, the `whatsapp_bridge` channel. After a transfer to another system, the number signs in again.

An agent sees the numbers with the `messengers.numbers` operation and the program with `bridges.state`. It can install and update the program after you confirm. Only a person scans the code from the screen.
