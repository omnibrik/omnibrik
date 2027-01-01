# Writing a module

A module adds to the CRM what cannot be built in the process builder: a step of its own, a button, a page, a messaging channel, scheduled work. It is one JSON file that an administrator installs on the **Modules** page.

First check whether you need one. Tables, processes, reports and menus without your own code are carried over with a [setup file](admin/changes.md), and a program that lives on its own only needs the [API](api.md).

## Install a ready one

**Settings**, **Modules**, **Install a module**. Choose a file or paste an address. Before installing you see what the module asks for, which addresses it talks to and what it will create. It gets no more than you approve and no more than you can do yourself.

A file without a signature can be installed, but the system warns you that its author cannot be verified. Who may install what is decided on the **Rules** tab.

## Your own in ten minutes

You need a copy of the project, see [Your first change](develop/start.md). In its folder:

```sh
npm run module new ../hello my.hello
npm run module check ../hello
npm run module dev ../hello
```

`new` creates a working starter: a table of notes and a button in the record card that marks a note as done. `check` verifies the description, permissions, types, code and translations. `dev` installs the module in the sandbox, or in your local system if there is no sandbox, and does it again after every save.

| File | What is in it |
|---|---|
| `module.json` | Name, permissions, tables and processes, buttons, pages, schedule |
| `src/main.ts` | Code. Every function named in `module.json` is exported from here |
| `pages/*.html` | Your own pages, if the ready blocks are not enough |
| `crm.d.ts` | Hints for the editor: everything the `crm` object can do |

## Code

```ts
const { notes } = crm.bases;

export async function done({ id }: ButtonInput): Promise<PageAnswer> {
  await crm.call('rows.update', { base: notes.id, items: [{ row: id!, fields: { [notes.fields.done]: true } }] });
  return { message: crm.lang === 'ru' ? 'Готово' : 'Done' };
}
```

The code runs inside the CRM in a sandbox. There are no files, no network and no Node there, only the `crm` object:

- `crm.call(operation, input)`: the same operations as in the [API](api.md), with the module’s permissions;
- `crm.fetch(address, …)`: a request to the addresses listed in `hosts`;
- `crm.secrets.use(name)`: a tag instead of a key. The server puts in the value, the code never sees it;
- `crm.settings`, `crm.bases`, `crm.processes`: the module’s settings and objects;
- `crm.lang` and `crm.companyLang`: the language of the person looking and the language of the company;
- `crm.store`: small records of its own;
- `crm.later(function, input)`: carry on in a separate run;
- `throw new Error('Out of stock')`: an error a person will see.

Rules that save time:

- Refer to the fields of your tables through `crm.bases`, not by their visible name: a person can change it.
- In filters and when writing, refer to a list option by its key, not by its word: `{ field: moves.fields.kind, op: 'eq', value: 'in' }`. Every company has its own words.
- An event may come twice. Your code must survive that.
- A module gets no event about what it wrote itself, otherwise it would keep starting itself.
- Ask for the narrowest permission: `own` means only what the module itself created.

## Several languages

Write a module for one company with plain strings. If others will install it too, any text can be given in several languages:

```json
"goods": {
  "name": { "ru": "Товары на складе", "en": "Goods in stock" },
  "title": "sku",
  "fields": { "sku": { "name": { "ru": "Артикул", "en": "SKU" }, "type": "text" } }
}
```

This works for everything people read: the names of tables, fields and options, the questions and messages of processes, reports, sections, buttons, settings. Placeholders such as `{{data.topic}}` stay in every language. The company gets the text in its own language. If it is missing, English is used, and if that is missing too, the first one written. The language of dates and amounts in a document template is chosen the same way: `"lang": { "ru": "ru", "en": "en" }`.

In the code, reply to the person in `crm.lang` and write to tables in `crm.companyLang`.

`npm run module check` names the places where a translation is missing: “No en translation: bases.goods.fields.sku”. It does not stop the module from being installed.

A company may change its language later. Its tables and processes keep their names, and a module update will not rename them. Only new tables come in the new language.

## A program on your own server

A module can talk to a program on your server, whatever language it is written in. The module’s page gives out the key and the signing secret. Every request carries `lang`: the program replies to the person in this language. Example: `examples/modules/messenger`.

## Your own messaging channel

A channel is described in `channels`: the module passes client messages with the operation `channels.receive` and gets replies in the `send` function. A channel can also:

- `acts` and `act`: edit and delete messages, add reactions, show “read” and “typing”. The operation `channels.change` passes on the same things done by the client;
- `oneByOne`: write from an ordinary company account. There will be no bulk mailings through such a channel, and processes need an administrator’s permission. If the server owner has kept [only the official ways](admin/messengers.md#keep-only-the-official-ways), the channel doesn’t work;
- `voice`: say which sound the service accepts as a voice message: `audio/ogg`, `audio/mp4` or `audio/wav`;
- `replyHours`: say for how many hours after the client’s message the service accepts a reply;
- `firstBy`: start a conversation by phone or nickname if the channel’s addresses are internal numbers. Return the real address from `send` or pass it with the operation `channels.address`;
- `later`: return a number of minutes from `send` if the outcome will be known later. `channels.status` reports it, and if it concerns one file out of several, with the `part` mark.

The rules are the same for all channels, see the [channel contract](develop/channel.md).

## Pack and hand over

```sh
npm run module pack ../hello
```

The signed file goes to `dist`. With the first one comes `author.key`: keep it and give it to no one. The CRM will not accept an update without this key.

In a new version raise `version`. An update keeps the changes people made to the module’s tables and processes and asks the administrator about new permissions again.

## Examples

In the folder `examples/modules`:

- `rooms`: no code, a table, a process, a report and a section;
- `requisites`: a button in a form that fills in company details, and the key of an outside service;
- `stock`: tables, events, a page of its own;
- `messenger`: a messaging channel and a program on your own server.

An AI agent knows all the properties of the file and the list of operations with their permissions: ask it to “write a module that…”. The module itself can have any license, see [The license](license.md).
