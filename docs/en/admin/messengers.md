# WhatsApp, Instagram and Telegram from the company account

A client writes to the company’s regular number or account, and employees reply right in CRM. Everything is connected on one page: **Settings**, **Channels**. For each messenger it shows the ways to connect it and how they differ.

A WhatsApp number can also be connected unofficially, with a code on the screen, like WhatsApp on a computer: [WhatsApp from a regular number](whatsapp.md). It’s free, and the phone keeps working, but the number may be blocked forever. The same kind of connection for Telegram, Instagram and X isn’t ready yet.

## What to choose

| | WhatsApp, official | WhatsApp, [regular number](whatsapp.md) | Instagram, official | Telegram, own account |
|---|---|---|---|---|
| Who allowed it | Meta | Nobody: the number may be blocked | Meta | Telegram |
| Price | The first 1,000 replies a month from a number are free; after that, and for templates, Meta charges | Free | Meta names no charge for messages | Free, no Premium needed |
| How long you can reply | 24 hours after the client’s words, then with a template | No limit | 24 hours | 24 hours, later from the phone |
| Writing first | With an approved template | If you allow it, up to a daily limit | Not possible | From the phone |
| Does the phone keep working | No: the number leaves the app | Yes | Yes | Yes |
| What to prepare | A Meta app, a number, CRM over https | The phone with the number, an Ubuntu server or Docker | A Meta app and its review, CRM over https | Your own bot |

CRM charges nothing for this and puts no intermediary in between: the keys are yours and are stored only on your server, encrypted.

## Telegram from your own account

1. Press **Connect** and choose the bot. Don’t have one yet? **Add a bot** is right there in the same window: [what you need for it](channels.md#telegram). The bot only passes messages along; clients don’t write to it.
2. In Telegram, open @BotFather, choose the bot and turn on Secretary Mode in its settings.
3. On the phone with the company’s account, open Telegram settings, the Chat Automation section. Enter the bot’s name, choose the chats and allow it to reply.
4. The account appears at the top of the **Channels** page. Are the instructions still open? They will tell you that the account is connected and take you to it. Make sure it’s yours, press **This is our account**, and choose who can see it.

Anyone can connect the bot to their own account. That’s why no message is saved before you confirm, and the **Not ours** button declines a stranger’s account.

- Only private chats get into **Inbox**, and only from that moment on. Groups, old messages, chats with bots, Telegram service messages and login codes are not taken.
- Replies from the phone are visible in the conversation too.
- Exclude the private chats that don’t belong in CRM in the same section of Telegram.

More from Telegram: [a bot for an account](https://core.telegram.org/bots/features#business-bots), [where it is in the settings](https://telegram.org/blog/ai-bot-revolution-11-new-features).

## WhatsApp

Press **Connect** next to **Officially, through Meta**. The guide opens right there, with the fields inside its steps. In short:

1. Create an app on the [Meta developers page](https://developers.facebook.com/apps) and enter App ID and App secret.
2. In WhatsApp, API Setup add the number and enter the two numbers shown below it.
3. Create a [system user](https://business.facebook.com/settings/system-users) and a permanent token with the `whatsapp_business_messaging` and `whatsapp_business_management` permissions.
4. Paste the address and the verify token shown by CRM into the Meta dashboard, and turn on the `messages` and `message_template_status_update` fields.
5. Press **Save and check**. CRM checks every value in turn and shows right in the window which one is wrong and in which step. If everything is right, the window closes and the card says **Active**.

Doesn’t CRM open over https? The card of the way and the beginning of the guide say so: Meta doesn’t send messages to such an address, so start with it.

### What to know in advance

- The number stops working in the phone app. Only Meta partners can keep it both there and in CRM, and CRM isn’t one yet. A number that already works in WhatsApp has to be deleted from the app first. A new one is easier.
- Messages are paid. Since October 1, 2026 Meta charges for replies too: the first 1,000 a month from each number are free. Meta charges for every delivered template at the country’s rate. Set the payment method in Meta right away: without it, Meta won’t deliver replies beyond the free ones. [Meta prices](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing).
- A new number needs a six-digit PIN: make one up and enter it, and CRM will register the number itself.
- WhatsApp has no editing or deleting of sent messages for programs. Reactions, read marks and “typing” work.
- Groups are not taken.

### 24 hours and templates

After the client’s message you can reply with regular text for 24 hours. The time limit is shown above the reply field. When it has passed, or the client has never written, a list of templates with the beginning of their text appears instead of the field. The places of a template are named by the words around them, such as “Your order … is ready”, and next to them is the example you gave Meta.

Templates are created and submitted for approval in [WhatsApp Manager](https://business.facebook.com/latest/whatsapp_manager/). Approved ones appear in CRM on their own. CRM sends templates with text, values and ordinary buttons. Templates with a picture, video or file in the header, carousels and login codes aren’t supported yet: they won’t be in the list.

In a process, a reserve template is chosen in the **Message to client** step, under **What if regular text isn’t accepted?** Then the request can write to a client first, or a week later.

## Instagram

You need a professional account and your own Meta app. Press **Connect**: the guide shows where to create the app and the token, and what to enter in the dashboard.

- Until Meta reviews the app (App Review), messages can arrive only from people you have added to it. To work with clients you have to pass the review: you’ll need a verified business and a video of how you reply.
- There are two kinds of tokens, Instagram Login and Unified Login. [Meta offers new apps the second one](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/migration-guide). CRM finds out which it is by itself.
- An Instagram Login token lives 60 days, and CRM renews it itself. For the other kind, it warns you two weeks before the token expires.
- A long reply goes out as several messages: Instagram allows up to 1,000 bytes in one. Of documents, only PDF gets through.
- Instagram fetches a file itself through a temporary link. The link lives an hour and opens only that file.

## If it doesn’t work

The reason is written on the connection’s card, and the administrator gets a notification. Press **Edit**: the window opens at the step where it can be fixed. Employees only see that the connection isn’t working and the administrator already knows. Most often it is:

| What it says | What to do |
|---|---|
| The token doesn’t work or is missing permissions | Create a new token and enter it: **Edit**, then **Save and check** |
| Meta sends messages to another address | Enter the address from the guide in the Meta dashboard. The other program will stop getting messages after that |
| The signature doesn’t match | The App secret belongs to another app. Copy it from where the webhook is set up |
| No messages from Meta yet | The app isn’t switched to Live, or the `messages` field isn’t turned on in the Webhooks section |
| Telegram doesn’t let the bot reply | The client hasn’t written for more than a day: write from the phone |
| **Messages that miss the CRM** | Meta sends messages of a number or an account that isn’t connected here. Most often the number was changed and the ID is still the old one: press **Edit** and enter the new one |
| The saved keys can’t be read | The `secret.key` file on the server has changed. Enter the keys of this connection again; the others aren’t affected |

Replies wait in the queue and go out when the connection is back. How long to wait is set at the bottom of the **Channels** page, usually a day. After that the message is marked as not sent, and an employee decides whether it’s still needed: an invitation for yesterday won’t reach the client.

If it’s unknown whether a message got through, CRM doesn’t repeat it: a person decides. If one file out of two arrived, **Retry** sends only the second one.

## Disconnect and restore

**Edit**, **Disconnect**: the keys are erased. The conversations stay, but you can’t write through this connection any more. It moves to the **Disconnected** section at the bottom of the page. Press **Restore** and enter the keys again: clients stay in their conversations.

Connecting the same number or account as a new one? CRM recognizes it and continues the earlier conversations, so a client doesn’t get a second one. If they weren’t open to everyone, they stay that way.

## Keep only the official ways

The server owner can forbid connections that the messengers themselves don’t allow: `CRM_MESSENGERS=official` in the [server settings](../server.md). Then an unofficial connection can’t be created on the screen, by a configuration file or by an AI agent. The ones that already worked, including module channels that write from an ordinary account, stop receiving and sending messages, and the bridge program stops. The conversations stay.

`CRM_MESSENGERS=off` closes the official connections too. Mail, Telegram bots, the website chat and the client portal work with any value.

## Configuration file and AI agent

Connections are stored in the `channels` section without keys: after a transfer, a person enters them. An AI agent sees the ways, the guides and the state through `messengers.list` and can walk you through the steps, but it’s better to enter the keys yourself.
