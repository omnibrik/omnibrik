# Add a template

The system has two catalogs. **Templates** are whole businesses: roles, tables, processes, reports. The process catalog holds single processes that people take one by one with **From the catalog**. Processes of the templates get into the second catalog by themselves, you do not write them twice.

| Folder | What is there |
|---|---|
| `server/src/modules/config/templates` | Businesses. `kit.ts`: how a template is written, `common.ts`: shared tables, fields and roles, `index.ts`: the list |
| `server/src/modules/config/recipes` | Shared processes, a file per group. `book.ts`: how they are written, `index.ts`: the list |
| `shared/src/config/catalog.ts` | Groups of both catalogs, “what to connect later”, search |

Nothing else needs changing except these folders and the dictionary: the screens, the API and the AI agent pick up new entries by themselves.

## A whole business

A template is an object with a description and a `parts` function that returns an ordinary [setup document](../admin/changes.md). Texts in the code are in Russian and are [translated](language.md) through the dictionary. A working example, a nail salon:

```ts
// server/src/modules/config/templates/beauty.ts
import type { FieldDef } from '@crm/shared/fields';
import { choice, field, hours, money, must, ref, task } from '../../../seed/processes.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, roles, serviceBase, SERVICES, services } from './common.ts';
import { ACCOUNT, base, CORE, keep, lead, process, role, run, views, work, type Builtin } from './kit.ts';

const VISITS = 'bases.nl_visits';
const mine = clients(client.from, client.next);
const visits: FieldDef[] = [
  field('nv_name', 'Визит', 'text', must), field('nv_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('nv_service', 'Услуга', 'link', { linkBaseId: SERVICES }),
  field('nv_sum', 'Сумма', 'money', must), field('nv_status', 'Статус', 'list', { options: [choice('new', 'Записан', 'blue'), choice('done', 'Пришёл', 'green')] }),
];

export const nails: Builtin = {
  id: 'nails', icon: 'calendar', name: 'Салон маникюра',
  about: 'Визиты, оплата и напоминание о новом визите.',
  group: 'beauty', words: 'ногти маникюр педикюр нейл брови ресницы',
  fits: ['Студия маникюра', 'Брови и ресницы'],
  lacks: 'Кассы здесь нет: чеки печатает ваша программа. Налоги своей страны вы вписываете сами.',
  later: ['telegram', 'site'],
  parts() {
    const bases = { clients: mine, price_list: services(), nl_visits: visits };
    const v = views({ reports: [], sections: [] });
    return {
      ...CORE, categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('visits'), inbox: INBOX,
      roles: roles('desk', 'owner'),
      bases: { ...CORE.bases, clients: clientBase(mine), price_list: serviceBase(), nl_visits: base('Визиты', 'calendar', 'Кто и когда приходил', visits) },
      processes: {
        nl_visit: process({
          group: 'visits', gain: 'Ни один визит не останется без оплаты.',
          name: 'Визит', about: 'Ресепшен принимает оплату, доход попадает в финансы.', icon: 'calendar', kind: 'visits',
          def: def({
            start: { kind: 'row', baseId: VISITS, on: 'create', filter: { match: 'all', items: [] } }, title: '{{row.nv_name}}',
            steps: [
              task('nl_pay', role('desk'), 'принимает оплату: {{row.nv_sum}}', hours(12)),
              money('nl_money', 'income', 'categories.service', ACCOUNT, ref('row.nv_sum'), '{{row.nv_name}}'),
            ],
          }),
        }, bases),
      },
      rights: {
        desk: { ...v.rights('desk'), bases: { clients: work, price_list: work, nl_visits: work }, kinds: { visits: run('all') } },
        owner: { ...v.rights('owner', true), caps: ['finance_view', 'reports'], bases: { clients: keep, price_list: keep, nl_visits: keep, staff: keep }, kinds: { visits: lead } },
      },
    };
  },
};
```

Then add it to `BUILTIN` in `templates/index.ts`. The order there is the order inside the group.

| Field | What to write |
|---|---|
| `id` | Latin letters. Never changes after a release |
| `name`, `about` | The name and a sentence or two about what will happen |
| `group` | A group from `BUSINESS_GROUPS`: `trade`, `beauty`, `health`, `learning`, `craft`, `auto`, `realty`, `service`, `travel`, `solo`, `addon` |
| `words` | Ordinary words separated by spaces: what people call this business. The search understands endings and typos |
| `fits` | Who else it suits. If the search matched one of these, the person sees that line |
| `lacks` | What is not here. Be honest: cash register, taxes, mandatory forms of a country |
| `later` | What to connect later: `mail`, `telegram`, `sms`, `site`, `pay` |
| `was` | Former addresses of your tables and roles if you changed them: `['bases.ws_clients']` |
| `hidden` | An address that shows the template was installed before. With it only such companies see the template |

## Shared tables and roles

Two templates side by side must not produce two “Clients” tables. So clients, services, products and payments come from `common.ts`:

- `clientBase(clients(client.address, client.from))`: name, phone, email and note are always there, the rest is up to you. Add your own field in the same place: `clients(field('nl_skin', 'Аллергия', 'text'))`;
- `serviceBase(services())`, `goodsBase(goods(good.min))`, `paymentBase(payments())` work the same way;
- a shared field can be made stricter by naming it again: `goods({ ...good.price, ...must })`. Its name and type stay the same;
- `roles('manager', 'desk', 'owner')`: shared roles. Every template gives them its own permissions, and they add up;
- `kinds(…)` and `categories(…)`: process types and categories;
- `nameOnly`: permissions for someone who does not need client contacts. In a table the company kept itself, such a role does not see the fields the template knows nothing about either.

A role of your own gets a name of its own: the system does not accept two keys with one name. Never add a role called “Administrator”.

On installation a template recognizes what is already there: by address, then by a former address from `WAS`, then by a process that already works, then by name in any language and by type. A phone and an email are recognized by type alone. Only the missing parts are added. A role with the same key but no traces of the template stays a stranger: the company may have added “Head” itself. Did you change an address that has been released? Write the former one into `WAS`, or older companies will get a second table.

## A process for the library

One entry in the file of its group. No file for the group yet? Add it to `RECIPES` in `recipes/index.ts`.

```ts
// server/src/modules/config/recipes/support.ts
import { all, branch, condition, field, must, task, when, workdays, choice } from '../../../seed/processes.ts';
import { clientBase, CLIENTS, clients, def, kinds, roles } from '../templates/common.ts';
import { role } from '../templates/kit.ts';
import { book } from './book.ts';

const fields = { clients: clients() };
export const support = book('support', () => ({
  complaint: {
    name: 'Жалоба клиента', about: 'Жалоба не потеряется: у неё есть ответственный и срок.', icon: 'message-circle', kind: 'support', words: 'претензия недоволен обращение',
    def: def({
      title: 'Жалоба: {{data.cm_client}}', form: [field('cm_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('cm_what', 'Что случилось', 'long', must)],
      steps: [
        task('cm_fix', role('manager'), 'разбирается: {{data.cm_what}}', workdays(1), [field('cm_said', 'Решено?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Нет', 'red')] })]),
        condition('cm_ok', 'Решено?', branch('cm_yes', 'Да', all(when('data.cm_said', 'eq', 'yes'))), branch('cm_no', 'Нет', null, task('cm_boss', role('owner'), 'решает, что делать с жалобой', workdays(1)))),
      ],
    }),
  },
}), fields, () => ({
  kinds: kinds('support'), roles: roles('manager', 'owner'), bases: { clients: clientBase(fields.clients) },
}));
```

| Field | What to write |
|---|---|
| Key (`complaint`) | The name in the catalog and the key of the process. Never repeated in books or templates |
| `about` | One sentence of benefit: what the person gets |
| `kind` | A type from `KINDS` in `common.ts` |
| `words` | Search words that are not in the name |
| `def` | The start, the form and the steps, in the same short notation as in templates |

The group is the first parameter of `book`: `sales`, `visits`, `clients`, `money`, `stock`, `people`, `papers`, `quality`, `support`, `tasks`. The last parameter holds the tables, roles, categories and accounts the steps refer to.

Need the same process in your template? Take it from the book `recipes/money.ts`: `processes: { ...recipe(money, 'payment_in') }`. The tables, roles and categories it refers to must be in the template too.

In a template a process has two fields for the catalog: `group` (required, `null` keeps it out of the catalog) and `gain` (a sentence of benefit when `about` says something else).

## Rules

- Field keys start with their own two-letter prefix and are never repeated: not in another table, nor among steps and form fields. `cl_`, `sv_`, `gd_`, `pm_` are taken by the shared tables.
- A condition on a list names the option by its key: `when('nv_status', 'eq', 'done')`. A company has other keys, the catalog finds its option by the label.
- Before a process creates a record in a shared table, it looks for one: a `record` step with `op: 'find'` and a condition on the phone. Otherwise a second enquiry makes a second client, and in a table with a unique field the request stops. See `lead_new` in `recipes/sales.ts`.
- “Only once” is marked by a separate field that only the process sets, like `pm_booked` in payments. People change dates and statuses themselves.
- A start on a date gets `missed: true` when a record entered late must not be skipped.
- Whatever may not add up is checked before stock or money changes.
- No countries, taxes or currencies. Amounts in examples are in the company’s main currency.
- A file starts with the comment `// Перевод: trDeep.` Put the translations into the [dictionary](language.md).
- Plain words. “Approves the purchase”, not “Initiates the procedure”.

## Check it

```sh
cd server
node --test test/config-templates.test.ts
node --test test/config-together.test.ts
node --test test/catalog.test.ts
node --test test/templates-catalog.test.ts
```

The first installs every template into an empty system and publishes its processes. The second installs all pairs and compares addresses. The third creates every catalog process in an empty system and in a system with similar tables of its own. The fourth looks at the cards and the search. Your template gets into all four by itself.
