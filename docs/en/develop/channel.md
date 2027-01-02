# Add a messaging channel

A channel declares itself and does only two things: it takes messages from the service and hands ours to it. Conversations, access rights, **Inbox**, requests, the queue, retries, the ban on bulk mailings, hidden phones, the **Channels** page, the configuration file and the operations for AI agents already exist and work the same for every channel.

| File | What is there |
|---|---|
| `server/src/core/channels.ts` | The contract itself: `registerChannel`, `receive`, `setStatus`, `changeAddress`, the sending queue |
| `server/src/core/channel-acts.ts` | Editing, deleting, reactions, “read”, “typing”: `receiveAct` and the queue of actions |
| `server/src/core/channel-rules.ts` | Whether you can write to this address now and why not. There must be no other place with such rules |
| `server/src/core/accounts.ts` | Connections: numbers and accounts, who can use them, pauses, failures |
| `server/src/modules/talk/accounts.ts` | Routes of the **Channels** page |
| `shared/src/talk.ts` | Types shared with the screen |

Ready examples: the Telegram bot in `server/src/modules/telegram/client.ts`, the website chat in `portal/site.ts`, email in `mail/send.ts`. WhatsApp through a third-party program next to the CRM: `modules/messengers`, and it is installed by `modules/bridges` together with the service from `deploy`. A channel needed by one company is better made as a [module](../modules.md): it has the same properties.

## The smallest channel

```ts
import { ChannelError, receive, registerChannel } from '../../core/channels.ts';
import { mark, tr } from '@crm/shared/i18n';

registerChannel({
  id: 'example', name: mark('Пример'), icon: 'message-circle',
  address: 'phone', // what the channel calls a person by: phone, email, nick or id
  limits: { text: 4000, files: 10, fileSize: 25 * 1024 * 1024 },
  async send(m) {
    const answer = await callService(m.account, { to: m.address, text: m.text, key: m.id });
    if (answer.blocked) throw new ChannelError(tr('Клиент заблокировал этот номер'), { fatal: true });
    return { externalId: answer.id };
  },
});

// The service delivered a message. Called inside a transaction.
await receive(tx, { channel: 'example', account, address: '+12025550123', name: 'Anna', text: 'Hello', externalId: 'm-1', at: '2026-01-15T10:00:00Z' });
```

## Receiving

- `externalId` is the message number in the service. A repeat with the same number records nothing, so if you are not sure a message was passed on, pass it again.
- `at` is the real time of the message. After a lost connection a late message takes its own place, not the end. If the sender sets the time, as in email, declare `senderClock: true`.
- `label` shows the address when the address itself is an internal number: a phone or a nickname. Without `label` the employee sees only the name.
- `confirmed` is only for what the service itself has verified. Conversations of one person with such a phone are joined without questions.
- `out: true`: we wrote it, but outside the CRM, for example from a phone. With `meta: { byPhone: true }` the message is marked **From the phone**.
- `meta: { hidden: 'phone' }`: the content can only be seen in the app on the phone, for example a view-once photo. Pass the words shown instead of it as a phrase in `meta.words` too: everyone reads them in their own language. Did the service open it later after all? Pass the real content through `receiveAct`: `kind: 'edit'`, `reveal: true` and `files`. It doesn’t count as an edit.
- `meta: { link: { url, name, note } }`: what the message points to, for example the story the client replied to. `name` and `note` are phrases. The link goes under the text.
- Save files first with `storeFile` from `modules/bases/files.ts`, and pass their ids in `files`.

## Sending

`send` works outside a transaction. It has 90 seconds for a message without files, plus a minute for every file and the time it takes over a slow connection: `timeFor(files)`. `m.id` stays the same on a retry: if the service supports it, pass it as the idempotency key.

The CRM itself drops a double click and a request repeated after a lost connection: the screen sends a press mark (`press` in `queueMessage`), and no second message with it appears.

A message with files often goes out in parts. To make sure the client gets nothing twice:

- record every part as soon as it is sent, and before sending check whether it has already gone;
- look at `m.signal` before each part. If the time is up, `throw outOfTime()`. Finish what you have started, a retry sends the rest;
- if the channel hangs anyway, a retry waits for the earlier attempt. If that one answers late, the message becomes sent.

| What happened | What to do |
|---|---|
| The service accepted the message | Return `externalId` |
| Accepted, and the outcome comes later | Return `later`: how many minutes to wait. Then `setStatus` with `id: m.id` |
| Asks you to wait | `ChannelError` with `retryAfter`: the attempt does not count |
| Retrying is useless | `ChannelError` with `fatal: true` |
| The connection was lost | Any other error: sending repeats by itself |

An employee sees the text of `ChannelError`. Say what happened and what to do, without keys or request addresses. Everyone reads a text built with `tr()` in their own language, even if the error happened for someone else.

`setStatus` accepts the service’s number or the CRM message id. With `before: true` all earlier messages to this client get the status too: that is how services report reading. A status never goes back. Does the service report on each part separately? Pass `part: true`: a failed part marks the message as not sent even if another part has been delivered.

**Retry** goes through the same checks as a new message: the reply window, permissions, the daily limit of first messages. A message that has waited longer than the settings allow doesn’t go out by itself, whoever is to blame for the wait. A channel with its own way of waiting, such as email with an hourly limit, declares `patient: true`.

Every connection has its own queue. `alive` says whether it works now: while it does not, its messages wait without using up attempts, and the other connections keep working.

The number works, but this particular client can no longer be answered from here, for example because you decided not to take their chat? Return the reason from `shut(db, contactId)`. The employee sees it instead of the reply box, and nobody can send a message there: not the screen, not a process, not an agent.

Replies work, but the service won’t let you write to strangers for now? Return the reason from `firstWait(db, account)`: people see it before sending, along with the time if you name it. Messages to those people themselves are refused by `shut`.

Replies work, but there’s something to know about this chat in advance? Return a hint from `hint(db, contactId)`. Is the chat still among the requests in the service itself? Name such conversations in `asks(db, dialogIds)`: they’re marked **Request** in the list.

The service has no captions for files? Send the files and the text as separate messages and declare `apart: true`: the employee is told before sending.

## Editing, deleting, reactions

Declare in `acts` what the service can do and for how many minutes after sending (0: no limit), and write `act`.

```ts
acts: { edit: 15, remove: 0, react: 0, read: 0, typing: 0 },
reactions: ['👍', '❤', '🔥'],
async act(a) {
  // a.kind, a.externalId, a.messageId, a.address, a.text. A repeat with the same a.id must not double anything
},
```

- The buttons appear by themselves and only where this is still possible. The server checks rights and time limits.
- The service lets you edit one message only a few times? Put that number into `edits`.
- Errors of `act` are the same as those of `send`. Until the service accepts an edit, the CRM keeps the old text.
- `receiveAct` passes on the same things done by the client. `wipe: true` erases the message on our side too: for disappearing messages.
- A person decided that this conversation does not belong here: `forgetContact` erases the address and everything written through it. The conversation stays if the client has other addresses.
- “Typing” bypasses the queue and is lost on failure: a few seconds later nobody needs it.

## Voice messages

A recording from the CRM comes to `send` as an ordinary file in `m.files`. List in `voice` which sound the service accepts, best first: `audio/ogg` (OPUS codec, one channel), `audio/mp4` (AAC) or `audio/wav`. Browsers record differently, and the CRM converts the recording to the first suitable kind itself. Without `voice` the employee records what plays almost everywhere: `audio/mp4` or `audio/wav`. There is no record button if `limits.files` is 0. Will the client get some kind from `voice` as an ordinary file? Repeat it in `voiceAsFile`, and people are told before recording.

## Reply window and templates

If the service accepts an ordinary reply only for some time after the client’s message, set `replyHours` or pass the exact time to `receive` in `until`. The employee sees until when a reply is possible, and the server refuses ordinary text that is late. CRM itself says what to do then: send a template or wait. If there is another way, such as replying from the phone, put it as a phrase into `lateReply`.

`templates` returns the templates approved by the service. It is called inside a transaction, so keep them in your own table and refresh them separately. The chosen template comes to `send` as `m.template`, and `m.text` holds the finished text for employees.

## Writing first

`first: true` allows starting a conversation by the phone or email from the client table. If the channel’s addresses are internal numbers, add `firstBy: 'phone'` or `'nick'`: `send` gets an address like `phone:12025550123`. Return the real one in `address` and its caption in `label`, and the conversation continues there. If you learn a new address later, call `changeAddress`. If there is already a conversation at it, the two are joined together with their requests, notes and client card.

## A one-by-one channel

Set `oneByOne: true` on a channel that writes from an ordinary company account: such numbers get blocked for bulk mailings. `channel-rules.ts` does the rest, and nobody can get around it:

| Who writes | What is allowed |
|---|---|
| A bulk mailing: a step inside **For each record**, a process started for many records at once | Never. If the client has another address, the message goes there, otherwise the record is skipped with a reason |
| A process, an AI agent, a program with a key | With an administrator’s permission and only to those who wrote within the last day |
| An employee, if the client has never written or has been silent for a long time | With an administrator’s permission and within a daily limit |
| An employee replies | Always |

If more messages are written in a minute than the connection allows, sending pauses and the administrator is notified. Messages that piled up while the connection was down or paused go out at the allowed rate every minute, without a pause. Sign-in and consent codes are not sent through such a channel.

Do not add a second check next to it: declare the property, and if a new rule is needed, write it in `refusal`.

## Connections

Describe in `connect` what a person has to enter, and the channel appears on the **Channels** page, in the `channels` configuration section and in the `messengers.*` operations.

```ts
connect: {
  fields: [
    { id: 'server', name: mark('Адрес сервера'), required: true, server: true },
    { id: 'token', name: mark('Ключ'), hint: mark('Возьмите его в кабинете сервиса'), secret: true, required: true },
  ],
  check: async (sql, a) => { /* not working: throw new ChannelError('What the person should do') */ },
  off: async (sql, a) => { /* sign out, remove the subscription */ },
},
```

Fields alone aren’t enough for a person without a technical background. Add to `connect`:

| What | Why |
|---|---|
| `guide` | Steps of the guide: texts, a link, what to copy to the service’s dashboard and which fields to fill in at this step. A person sees them in the connection window, and so does an AI agent |
| `id` of a step and `at` of an error | `throw new ChannelError(text, { at: 'token' })` names the field or the step where it can be fixed. The window opens at it |
| `obstacle` | What the server itself lacks, such as an https address. It is visible before anyone starts connecting |
| `pattern` and `wrong` of a field | What a correct value looks like and what to say if something else was entered |
| `options` | The field is chosen from a list instead of typed |
| `unique` | The field that can’t match in two connections: a number. A disconnected connection is recognized by it too, and is brought back instead of creating a new one |
| `same` | The same when one field isn’t enough: return the id of the disconnected connection of this account |
| `changed` | The details or the keys were changed: forget what belonged to the previous number |
| `facts` | What to show on the card: the number, the token’s expiration |
| `asks`, `accept`, `refuse` | The account is connected on the service’s side, and here an administrator confirms that it’s the company’s own. Save nothing before that |

A channel can also have `price` (what the service charges for) and `state` (whether a channel with its own page works). The ways of one messenger and the difference between them are described in `shared/src/messengers.ts`: enter your channel’s id there, and it will appear next to the others.

Receiving webhooks, checking the signature, templates and sending in parts already exist in `server/src/modules/meta`: take it as an example.

- The record is in `channel_accounts`. Its `account` is what `contacts.account` holds, what comes to `send` and what you pass to `receive`.
- `secretsOf(a)` reads the keys. They never get into replies, the log or error texts. For a field with `server: true` a changed address requires entering the keys again.
- It broke: `accountFailed`, administrators are told once. It works again: `accountWorks`.
- `doorSql`, `isShut` and `doorPeople` decide who can use a connection. A table of your own is rarely needed, but it gets the same rights too: `keepsDoors('mail', 'mailboxes')`.

## What not to do

- Do not go to the network outside `send`, `act` and `check`. In a sandbox copy nobody calls them, and you stop receiving yourself: `if (config.sandbox) return`.
- Do not put a phone into the text, `meta` or names. Its place is `address`, `label` and `confirmed.phone`: from there it is shown with dots if the field is hidden.
- Do not make your own queue or notifications: the message may have arrived, and a person must decide to repeat it.

## Check

Take the fakes from `server/test/channels-kit.ts` and check: the message came twice, the service is silent, dropped the connection, asked to wait, an edit came late, the connection was turned off in the middle of sending. In tests the other service is fake and lives on 127.0.0.1.
