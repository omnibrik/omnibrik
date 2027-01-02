# Telegram from a regular account

Clients write to the company’s regular Telegram account, and employees reply right in the **Inbox**. You sign in with a code from the screen, like in Telegram on a computer. The phone keeps working, there’s no time limit for replies, and you can write first if you allow it. But this is an unofficial program, and Telegram may block the account for bulk mailings or complaints.

Don’t want to risk the account? There’s still the [bot](channels.md#telegram): clients write to it and not to a person, but there is no risk.

## What you’re risking

- Telegram allows third-party programs but watches them more closely. It blocks accounts for bulk mailings and complaints, sometimes forever, and we won’t be able to get yours back. Connect a work account that you are ready to lose.
- From the minute you connect, all direct chats come to the Inbox. Groups, channels, bots and old conversations aren’t taken.
- Employees see the people from the contacts under the names from your phone. The program also sees the names of people from your groups, but the CRM erases them within 10 minutes.
- Login codes that Telegram itself sends don’t get into the CRM. But a code that an ordinary person forwards can’t be told from a conversation: those who can open the account will see it.
- When an employee replies, the client sees that their messages were read. This can’t be turned off.

To make the account last longer, reply to those who wrote first, don’t send the same text to strangers and don’t connect an account you’ve just created. Nobody can send bulk messages through it in the CRM, not even processes.

If in doubt, ask a lawyer: your company is responsible for conversations with clients and for storing them.

## What you need

- A server where the CRM was installed with the [install command](../server.md), or [Docker](../docker.md). This way doesn’t work if the CRM runs from a folder or on Windows: instead of a button you’ll see why.
- An Intel or AMD processor (x86-64). This connection hasn’t been tested on ARM servers yet, so the CRM won’t offer it there.
- Free memory. The bridge program, together with the process that watches over it, usually needs 100 MB, but it can take up to 400: check that this much is free.
- Internet access on the server. Telegram itself must be reachable from it.
- The phone with this account and a second screen, for example a computer: the code is scanned with the phone’s camera.
- Two keys from Telegram. You get them once for the whole company. It’s free and takes about three minutes.

## Telegram keys

Telegram asks every program to have its own keys. The CRM has no shared ones: if everyone used the same keys, one stranger’s mailing would stop everybody. The connection wizard walks you through the steps, here they are:

1. Open [my.telegram.org](https://my.telegram.org/auth?to=apps). Enter your account’s phone number with a plus and the country code. The code comes as a message in Telegram itself, not by SMS.
2. Open API development tools. You won’t have to program anything: you only need two values from that page. Has this phone number already been used to get keys? The site shows them right away, and you can skip steps 3 and 4.
3. In App title enter your company’s name, without the word Telegram. In Short name, any word of 5 or more Latin letters. Platform: Desktop. Leave the rest alone.
4. Press Create application. The site answered ERROR and explained nothing? Turn off your VPN, wait a few minutes or open the page in another browser.
5. Copy App api_id (a number) and App api_hash (32 characters) into the CRM.

Swapped the two fields? The CRM notices and offers to swap them back. It doesn’t accept keys from examples and other programs: Telegram knows them and closes sign-in with them.

App api_hash is kept encrypted, and nobody can see it again. You can replace the keys on the program’s card, in the **Bridge programs** section, with the **Replace keys** button. The App api_id in use now is shown there too. The connection drops for a minute, and connected accounts may have to sign in again.

## Connect

1. **Settings**, **Channels**, Telegram. Click **Connect** next to **From a regular account, by QR code**. It says **Coming soon** instead of the button? Then there’s no verified program for this server yet, and it’s too early to get the keys.
2. Read the warning and agree. The CRM remembers who agreed and when, and won’t ask again even if you continue tomorrow.
3. Name the connection and choose who can open it. Administrators see everything anyway, so choose the role that replies to clients: other employees won’t see the conversations. This role needs access to the **Inbox**, otherwise the CRM warns you that nobody will read them.
4. Enter the keys. Connecting a second account? This step won’t be there.
5. **Install**. The CRM downloads the bridge program, compares it with the verified one and starts it. It usually takes a couple of minutes, and you can close the window.
6. Enter the people you don’t want to take, by phone number or @username, and click **Show the code**.
7. In Telegram on the phone, open “Settings”, “Devices”, “Link Desktop Device” and point the camera. The code changes by itself about every half a minute, there’s no need to hurry.
8. Is a cloud password turned on? The CRM asks for it right there. It’s the Two-Step Verification password from Telegram’s settings, not a code from a message. It goes only to Telegram, and the CRM doesn’t keep it. It didn’t fit: enter it again. You have about ten minutes for the whole sign-in.

Done: ask someone to write to the account, and the conversation appears in the **Inbox**. Telegram sends a message about a new login to the phone, and “Omnibrik CRM” appears in “Devices”. That is the CRM: don’t end that session, or it will be disconnected.

You can connect several accounts, they share one program and one pair of keys.

## How to use it

The conversation looks like any other, with “unofficial” next to the channel.

- Text, files, voice messages, replies to a particular message, reactions and editing (two days) work in both directions.
- Telegram doesn’t say whether a message was delivered: “sent” is followed by “read”.
- Deleted a message here? It disappears for both sides, and there’s no time limit.
- Someone replied from the phone? The message appears in the CRM marked **From the phone**, and the conversation stops waiting for a reply. An automatic reply the phone sent by itself within a couple of seconds doesn’t count as an answer.
- A client calls: a record stays in the conversation. You can only answer the call on the phone. Sometimes Telegram doesn’t say how the call ended. Then the record says so, “How it ended is unknown”, and it’s better to call back.
- Disappearing messages are deleted in the CRM too. Telegram’s rules require it, so there’s no choice here.
- View-once photos, secret chats and stories can only be seen on the phone. A poll is shown in the CRM as text, and you vote on the phone.
- Not even the person’s name is known? The conversation is called “No name” with the last digits of an internal number. You can reply as usual, and an employee can enter the name.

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

Allowed writing first? The **Write** button appears on the client’s card. The CRM looks for the person by the @username or the phone number in their row. Choose these fields in the **Inbox**, **Inbox settings**: **Phone** and **Handle**. A link like t.me/name also works in the handle field.

Are both fields filled in? The CRM looks by the @username. This is more reliable: Telegram finds a person by phone number only if they allowed it in the settings. Not found? Write from the phone: the chat will appear here too.

Messages to strangers are what Telegram watches most closely. If it refuses one, the CRM stops opening new chats from this account for 24 hours so that it doesn’t get blocked. You can still reply to those who have written before. The account’s card and the message window show how long to wait. @SpamBot in Telegram itself tells you how long the restriction lasts.

## Personal chats

The **Personal** button on the account’s card: find the person in the contacts or enter a phone number or @username. Their new messages will stay only on the phone. If a conversation has already come in, the CRM asks whether to delete or keep it.

An @username is more reliable. Telegram gives the phone number only if the person has made it visible, so a chat with someone you entered by phone may still appear. Remove it from the conversation itself: the menu, **Remove from the CRM and stop taking**. Changed your mind? **Take again** in the same list.

## The bridge program

The connection is kept by a separate program, [mautrix-telegram](https://github.com/mautrix/telegram). It’s someone else’s work under the AGPL-3.0 license, and it talks to Telegram through the Telegram API. It isn’t part of the CRM: your server downloads it from its authors and doesn’t change it. It runs as its own user and can’t see the company’s files or the database password. If it breaks, the rest of the CRM keeps working.

Which version the CRM installs, how it’s updated and how to go back is the same for all bridges: [program updates](whatsapp.md#updates). If the WhatsApp bridge is already on the server, this is a second program of the same kind next to it, and the CRM shows how much memory is free before installing.

Account sign-ins aren’t included in a [backup](updates.md), only the conversations and the Telegram keys are. After you move to another server, install the program and sign in again: clients stay in the same conversations.

## Disconnect

Click **Disconnect** on the account’s card. The CRM signs out of the account, the conversations stay. Then check the phone: “Settings”, “Devices”. If “Omnibrik CRM” is still there, tap it and end the session.

You can bring the account back on the same page, in the **Disconnected** section: show the code again, and the conversations continue. No more accounts? **Remove the program** deletes it and its data from the server. The Telegram keys stay, so you won’t have to enter them again next time. Don’t need them either? **Erase keys** is in the same place.

## If it doesn’t work

The reason is on the card. For anything serious, the administrator gets a notification. Meanwhile, replies wait in the queue.

| What it says | What to do |
|---|---|
| Telegram didn’t send a code | Most often it’s the keys: click **Correct the keys** and compare both values. The keys are right? Then Telegram can’t be reached from this server |
| The password didn’t fit | You need the cloud password, not a code from a message. Forgot it: reset it in Telegram on the phone |
| Too many attempts | Wait and start with the code. Don’t click many times in a row |
| The bridge program didn’t install | Wait a minute and try again. Didn’t help: check that the server has enough free memory and open the log: `sudo crm logs main tg`, in Docker `docker compose logs crm`. The reason is in the last lines |
| The account is already connected officially | Every message would come twice. Disconnect that connection: **Edit** on its card, then **Disconnect** at the bottom of the window. Then sign in again |
| **The connection is coming back** | Nothing: it usually takes seconds. If it isn’t back in 15 minutes, you’ll get a notification |
| **Sign in again** | The CRM’s session was ended in “Devices”, or Telegram closed it. The button on the card, and the code again. Look at the messages from the gap on the phone |
| Telegram asks to wait | Nothing: replies go by themselves at the time shown. One message may stay unsent, click **Retry** on it. It happens every day? Write less often |
| New chats are on hold | Wait until the time shown. You can still reply to those who have written before |
| **The account is restricted** | Open Telegram on the phone and ask @SpamBot. The account was deleted or blocked? Only Telegram support can bring it back |
| **The bridge program isn’t running** | **Restart** on the program’s card. Didn’t help: `sudo crm bridge main tg` on the server and `sudo crm logs main tg`. Docker doesn’t have these commands, the log is in `docker compose logs crm` |
| The server can’t reach GitHub | Download the file from the [authors’ page](https://github.com/mautrix/telegram/releases) and [install it with a command](../server.md#messenger-bridges). In Docker you [put the file into the data folder](../docker.md#a-bridge-without-access-to-github) and press the same button |

Was the bridge down for a long time? When it starts, it fetches what it missed. But the first message of a new person from that time may not arrive, even though the chat appears: look at the latest chats on the phone.

## If you need to forbid this

The owner of the server can close unofficial connections: [`CRM_MESSENGERS=official`](messengers.md#keep-only-the-official-ways).

## AI agent and configuration file

The account, its access and its rules are in the `channels` part, the `telegram_bridge` channel. After a transfer to another system, you sign in to the account again, and a person enters the keys: they never get into the configuration file.

An agent sees the accounts with the `messengers.numbers` operation and the program with `bridges.state`. It can install and update the program after you confirm. The keys, the code from the screen and the cloud password stay with a person.
