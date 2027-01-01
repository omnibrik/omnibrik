# Add a template

The system has two catalogs. **Templates** are whole businesses: roles, tables, processes, reports. The process catalog holds single processes that people take one by one with **From the catalog**. Processes of the templates get into the second catalog by themselves, you do not write them twice.

| Folder | What is there |
|---|---|
| `server/src/modules/config/templates` | Businesses. `kit.ts`: how a template is written, `common.ts`: shared tables, fields and roles, `index.ts`: the list |
| `server/src/modules/config/recipes` | Shared processes, a file per group. `book.ts`: how they are written, `index.ts`: the list |
| `shared/src/config/catalog.ts` | Groups of both catalogs, “what to connect later”, search |

Nothing else needs changing except these folders and the dictionary: the screens, the API and the AI agent pick up new entries by themselves.

## A whole business

A template is an object with a description and a `parts` function that returns an ordinary [setup document](../admin/changes.md). Texts in the code are in Russian and are [translated](language.md) through the dictionary. A working example, a nail studio. Almost everything in it is shared: only two fields, one question in the form and the permissions are its own.

```ts
// server/src/modules/config/templates/nails.ts
// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
import type { FieldDef } from '@crm/shared/fields';
import { field } from '../../../seed/processes.ts';
import { tuned } from '../recipes/book.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { visitClient, visitRecipes } from '../recipes/visits.ts';
import { categories, client, clientBase, clients, INBOX, kinds, paymentBase, payments, roles, seen, service, serviceBase, services, visitBase, VISITS, visits, visitTime } from './common.ts';
import { CORE, keep, lead, look, own, run, views, work, type Builtin } from './kit.ts';

const bases: Record<string, FieldDef[]> = {
  clients: clients(client.from, ...visitClient, field('nl_skin', 'Аллергия', 'text', { personal: true })), price_list: services(service.open), payments: payments(),
  visits: visits(visitTime({ by: 'vi_master', roles: ['roles.master'] }), field('nl_color', 'Цвет и дизайн', 'text')),
};
const flows = () => ({
  ...tuned(visitRecipes({ ask: { form: [field('bk_color', 'Какой дизайн хочется', 'text')], set: { nl_color: 'bk_color' } } }), bases, 'visit_link', 'visit_desk', 'visit_remind', 'visit_close', 'visit_cancel', 'visit_again'),
  ...tuned(moneyRecipes(), bases, 'payment_in'),
});

export const nails: Builtin = {
  id: 'nails', icon: 'calendar', name: 'Студия маникюра',
  about: 'Клиенты записываются сами, получают напоминание, а вы видите день каждого мастера и деньги.',
  group: 'beauty', words: 'ногти маникюр педикюр нейл',
  fits: ['Маникюр на дому', 'Педикюр'],
  lacks: 'Кассы здесь нет: чеки печатает ваша программа. Налоги своей страны вы вписываете сами.',
  later: ['telegram', 'site'],
  examples: { price_list: [{ sv_name: 'Маникюр', sv_minutes: 60, sv_open: true }, { sv_name: 'Педикюр', sv_minutes: 90, sv_open: true }] },
  parts() {
    const v = views({
      reports: seen(['owner'], 'paid', 'visits', 'services'),
      sections: [{ name: 'Записи студии', icon: 'calendar', roles: ['desk', 'master', 'owner'], blocks: [
        { id: 'tasks', kind: 'tasks', width: 'half', title: '' },
        { id: 'day', kind: 'base', width: 'full', title: 'Кто сегодня придёт', baseId: VISITS, view: 'calendar', field: 'vi_at', columns: ['vi_name', 'vi_service', 'vi_status'] },
      ] }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('visits', 'payments'), inbox: INBOX,
      roles: roles('desk', 'master', 'owner'), processes: flows(),
      bases: { ...CORE.bases, clients: clientBase(bases.clients), price_list: serviceBase(bases.price_list), payments: paymentBase(bases.payments), visits: visitBase(bases.visits) },
      rights: {
        desk: { ...v.rights('desk'), inbox: 'all', bases: { clients: { ...work, hidden: ['nl_skin'] }, price_list: look, payments: work, visits: work }, kinds: { visits: run('all') } },
        master: { ...v.rights('master'), bases: { price_list: look, visits: { ...own, create: false } } },
        owner: { ...v.rights('owner', true), caps: ['finance_view', 'reports', 'personal'], bases: { clients: keep, price_list: keep, payments: keep, visits: keep, staff: keep }, kinds: { visits: lead, payments: lead } },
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
| `words` | Ordinary words separated by spaces: what people call this business. The search understands endings and typos. A whole word ranks above the beginning of a word, the name and `words` above `fits`. No need to repeat words from the name |
| `fits` | Who else it suits. If the search matched one of these, the person sees that line |
| `lacks` | What is not here. Be honest: cash register, taxes, mandatory forms of a country |
| `examples` | Example records, see [below](#example-records) |
| `later` | What to connect later: `mail`, `telegram`, `sms`, `site`, `pay` |
| `was` | Former addresses of your tables and roles if you changed them: `['bases.ws_clients']` |
| `hidden` | An address that shows the template was installed before. With it only such companies see the template |
| `narrow` | A narrow business with common words in its name: it ranks below the usual ones in the search |
| `visits` | Its own share in the booking processes, see [below](#two-businesses-side-by-side) |

## Example records

An empty list of services stops people: without a service there is nothing to book. So a template can bring the first records.

```ts
examples: { price_list: [{ sv_name: 'Маникюр', sv_minutes: 60, sv_open: true }, { sv_name: 'Педикюр', sv_minutes: 90, sv_open: true }] },
```

The key is a table of the template, inside are records by field keys. A list option is written as its key, a link as the title of the record: `{ zz_service: ['Маникюр'] }`. The table being linked to goes first.

- Before the installation the person sees the list and the switch **Add samples, you can edit or delete them**. It is on from the start and can be turned off.
- The records are created on behalf of the person who installs, with their permissions. They do not start processes.
- A table that already has records gets no examples. So a second installation doubles nothing.
- Undoing the installation removes the examples nobody has touched. One that was edited or is already used by another record stays.
- No prices, no people and no made-up clients. Only what almost everyone will use: services with minutes, stages, categories.

A setup file has the same `examples` field. The API adds them with `examples: true` in `config.plan` and `config.apply`. The AI agent adds them by itself unless asked not to, if its key may change records.

## Shared tables and roles

Two templates side by side must not produce two “Clients” tables. So clients, services, products and payments come from `common.ts`:

- `clientBase(clients(client.address, client.from))`: name, phone, email and note are always there, the rest is up to you. Add your own field in the same place: `clients(field('nl_skin', 'Аллергия', 'text'))`;
- `serviceBase(services())`, `goodsBase(goods(good.min))`, `paymentBase(payments())` work the same way;
- `visitBase(visits(visitTime()))`: appointments. `visitTime()` suits a person who works alone, `visitTime({ by: 'vi_master', roles: ['roles.master'] })` suits a team. The length comes from the service. The specialist owns their appointment, so with the “Own” permission they see only their own clients. To offer a client only the people who do the service, take `services(service.who)` and `serviceWho: ['sv_who']`;
- `seen(['owner'], 'paid', 'debts', 'visits', 'services')`: shared reports. A report is recognized by name, take identical ones from here;
- a shared field can be made stricter by naming it again: `goods({ ...good.price, ...must })`. Its name and type stay the same;
- `roles('manager', 'desk', 'owner')`: shared roles. Every template gives them its own permissions, and they add up;
- `kinds(…)` and `categories(…)`: process types and categories;
- `nameOnly`: permissions for someone who does not need client contacts. In a table the company kept itself, such a role does not see the fields the template knows nothing about either.

A role of your own gets a name of its own: the system does not accept two keys with one name. Never add a role called “Administrator”.

On installation a template recognizes what is already there: by address, then by a former address from `WAS`, then by a process that already works, then by name in any language and by type. A phone and an email are recognized by type alone. Only the missing parts are added. A role with the same key but no traces of the template stays a stranger: the company may have added “Head” itself. Did you change an address that has been released? Write the former one into `WAS`, or older companies will get a second table.

## Ready processes in your template

Look into `recipes` before you write a process. Does one fit as it is? `processes: { ...recipe(money, 'payment_in') }`. Do you need another role, fields of your own or an extra step? `tuned` builds it with options: `...tuned(visitRecipes({ desk: 'helper' }), bases, 'visit_remind')`. The tables, roles, categories and process types it refers to must be in the template too.

| Function | Processes | What you can set |
|---|---|---|
| `visitRecipes` | `visit_link` booking by link, `visit_desk` book a client, `visit_remind` reminder, `visit_close` visit finished and paid, `visit_missed` no-show, `visit_cancel` a cancellation frees the time, `visit_again` time to come again, `visit_share` the provider’s share | Roles, one specialist or several, your own questions (`ask`), your own fields and steps at the end of a visit (`close`), the cancellation rule (`rule`), `quiet`: no names in titles, `family`: one phone for a family, `askDesk`: a question for staff only, `sum`: the amount in the appointment itself, no share without it, `every`: the next visit day from the service, `lost`: a no-show is invited the next day by `visit_again`, `from`: ask how they found you, `cash`: who sees the payment in the request, `boss`: who decides whose pay it is when the specialist has left, `booked`: what to do right after the booking, for example add a pet’s card |
| `classRecipes` | `class_week` the schedule fills itself, `class_rest` group break, `class_moved` class moved, `class_link` class booking by link, `class_desk` book into a class, `class_remind` reminder, `class_done` who was absent and pay for the class, `class_off` class canceled, `class_free` a seat from the waiting list, `class_trial` follow-up after a trial | Roles, how people come (`how`), `family`: a child is booked, `queue`: waiting list, `seated`: what to do once the seat is taken (find a pass), `roster`: permanent group members, `mark`: your own fields and steps after a class, `about`: ask how they found you and whether you may write. The price of a single visit is in the fields `oncePrice.group` and `oncePrice.lesson`, and `seatPay` in payments remembers its bill |
| `salesRecipes` | `lead_new` new enquiry, `lead_stuck` stuck enquiry | Who answers and how fast, your own questions (`ask`), what to create once agreed (`won`) |
| `moneyRecipes` | `payment_in` payment received, `payment_fix` payment corrected, `payment_remind` reminder, `payment_late` overdue, `payment_parts` installments, `payment_some` part of a bill was paid, `payment_ok` expense approval | Roles, income category, `refused`: what to do once the operations manager cancels the bill, `carry`: your own payment fields that move to the remaining part, `parts`: your own amounts that are split together with the bill, `asks: mineOr('manager')`: whoever looks after the client asks about the debt |
| `clientRecipes` | `client_back` win back a client, `review_ask` ask for a review | Roles, after how many days, the text, `booked`: skip those already booked |
| `supportRecipes` | `complaint` complaint | Roles |

Bookings need a few client fields, there is a ready set: `clients(...visitClient)`. `cl_last`, “Last visit”, is filled in by `visit_close`. A business without appointments adds this step where an order is finished, otherwise `client_back` has nothing to count from.

The pieces these processes are made of are in `recipes/steps.ts`:

- `withClient` finds a client by phone or adds a new one. With `whoIs(id)` in the form and `newOne(id)` an email alone is enough;
- `seenBy('manager', 'owner')` hides a request field from everyone else, `hiddenFrom('maker', 'manager', 'owner')` only from the person who does the work: use it when the amount later goes to “Payments”, where others see it too. Put an amount that not everyone may see into such a field: in a `{{row.…}}` text everyone who sees the task reads it;
- `tell` writes to the client, and when there is nowhere to write, gives a person a task. With it the template works on the first day, without email or messengers;
- `invite` and `callBack` invite a client again, by message or by phone;
- `onDate` watches a date in any table: a contract, a membership, a policy, the next call on a deal. It needs the table, the field, the time and the possible answers. A new date starts the process again. The same date in the same record does not work twice, so today in a “Later” answer becomes tomorrow. In your own steps write a date with `notToday('data.<field>')`;
- `fromLimit` asks for approval of large amounts only, `LIMIT` asks what counts as large;
- `unless` withdraws a task when it is no longer needed: the visit was moved, the result came. In `onDate` it is `gone`;
- `taken` with the options `HOW_PAID` and the fields `restForm` from `recipes/money.ts` records a payment in full, in part or as a debt;
- a “Find” step can find several records: `step:<id>` changes all of them, `ref:step.<id>.rowId` only the first one;
- `howMany` counts records of a table, `count` works out a formula. The answer is in `data.<id>`;
- `board` and `calendar` give a new table a board and a calendar.

Open a calendar in a section ready for work: `calendar: 'day'` or `'week'` for bookings with a time, `calendar: 'plan'` (the booking grid) for booking by days. The `config` of a table view understands the same key. A free spot in the block opens the process from `processId: 'processes.visit_desk'`: its time field has to take the rules from this calendar (`same`), and then the time and the specialist are already in the form. A view that does not suit the field, or a process that is not started with a button, is refused with the reason.

```ts
term: process({
  group: null, name: 'Договор заканчивается', about: 'За месяц до конца менеджер продлевает или закрывает договор.', icon: 'bell', kind: 'paperwork',
  def: onDate('zt', {
    base: 'bases.zz_flats', field: 'zz_until', shift: { n: 30, unit: 'day', dir: 'before' }, open: [when('zz_status', 'eq', 'on')],
    title: 'Договор заканчивается: {{row.zz_name}}', who: role('manager'), ask: 'продлевает договор: {{row.zz_name}}', question: ['Что решили', 'Что решили?'],
    next: { id: 'next', label: 'Продлили', color: 'green', day: 'Новая дата' }, ends: [{ id: 'off', label: 'Закрыли', color: 'slate', set: { zz_status: val('off') } }],
  }),
}, bases),
```

The library also has processes without options. Take them as they are and bring their tables into your template, so that a second “Suppliers” never appears next to the first:

| File | Processes | Tables and prefixes |
|---|---|---|
| `suppliers.ts` | `new_supplier` new supplier, `stock_count` stock count | `suppliers` `spl_`, `stock_counts` `stc_` |
| `spending.ts` | `expense_back` reimbursement, `cash_out` cash advance, `supplier_bill` supplier invoice, `regular_payment` regular payment | `cash_given` `csg_`, `supplier_bills` `sbl_`, `regular_payments` `rgl_` |
| `team.ts` | `trip` business trip, `candidate` candidate, `new_hire` hiring, `probation` probation period, `staff_review` review, `birthday_staff` birthday | `trips` `trp_`, `candidates` `cdt_`, `staff_talks` `stk_` |
| `approvals.ts` | `document_ok` document, `contract_ok` contract, `contract_end` contract is ending, `general_request` general request | `company_papers` `cpr_`, `contracts` `ctr_` |
| `quality.ts` | `day_open` and `day_close` checklists, `morning` summary, `incident` incident, `spot_check` spot check | `day_checks` `dch_`, `incidents` `inc_`, `jobs` `jbs_` |
| `helpdesk.ts` | `ticket` question by link, `ticket_chat` question from a chat, `broken` something broke, `maintenance` maintenance, `gear_out` give and return | `tickets` `tck_`, `gear` `ger_` |
| `projects.ts` | `project_start` project start, `meeting` meeting, `publication` publication, `week_answer` and `week_report` weekly report | `meeting_notes` `mno_`, `posts` `pst_`, `week_reports` `wrp_` |
| `care.ts` | `client_start` first steps, `refund` refund, `birthday_client` birthday | `returns` `rfn_` |
| `events.ts` | `intake` questionnaire, `event_join` and `event_remind` event, `waitlist` waiting list | `intake_forms` `itk_`, `happenings` `hpn_`, `event_guests` `egu_`, `waiting_list` `wtl_` |
| `classes.ts` | the `class_*` processes from the table above | `groups` `grp_`, `lessons` `lsn_`, `attendance` `att_` |
| `classes.ts`, `asSchool` | the same for studies: `lesson_*`. A school and a studio live side by side and do not get in each other’s way | `school_groups` `scg_`, `school_lessons` `scl_`, `school_journal` `scj_` |

Does the business repair things or rent them out by the day? The path of an order is put together from ready pieces:

| File | Functions | Where to look |
|---|---|---|
| `fixing.ts` | `fixFields` order fields, `intake` and `accepted` drop-off, `fixFlow` inspection, price, client approval, work, handover and payment, `paidFor` and `advance` deposit, `partFields` and `partFlow` ordering a part | `auto.ts`, `service_center.ts` |
| `bookings.ts` | `bookFields` and `payFor` booking fields, `bookByLink` and `bookByHand` booking free days, `holdFlow` deposit by a date, `freeFlow` cancellation and refund, `longer` extension, `payFrom` what to pass to `settle` | `rental.ts`, `stay.ts` |

- The fields have the same names, only the prefix changes: `wr_status`, `aor_status`. Put your own fields and questions next to them.
- Booked days are held until the client has missed three calls. Then an employee decides whether to keep holding them or release them: the text of that task is `silent`.
- `turn: true` in `Days` means the next guest can check in on the check-out day. In a rental that day is taken.
- The commission rule takes the technician’s percentage from `data.<prefix>_share`: that is the work without parts. Ship the rule itself with `active: false` and no rate: nobody is paid anything until the manager enters a percentage. Remind them on their first screen.

Does the business sell products? Stock is shared by all templates, so only the steps from `recipes/goods.ts` change it:

| Function | What it does | Where to look |
|---|---|---|
| `goodsRecipes` | Ready-made processes: `stock_arrival` receiving, `stock_sale` sale, `stock_back` return from a buyer, `stock_off` write-off, `stock_check` what to reorder | `shop.ts`, `bricks.ts` |
| `lineFields`, `lineForm`, `addLines` | A table of order items, five “product and quantity” rows in the form, and saving them to the order | `shop.ts` |
| `reserve` | Sets products aside and calculates the total. Not enough stock: an employee decides whether to wait, ship without it or cancel | `shop.ts`, `wholesale.ts` |
| `giveLines`, `giveBack` | Puts a whole order or a single item back on the shelf | `shop.ts` |
| `payFirst` | Waits for payment until a given day | `wholesale.ts` |

- A product with empty stock isn’t counted: a cake made to order is set aside without a count.
- Tell `lineFields` which orders can still get a product. Otherwise someone adds one to an order that has been sent, and the total doesn’t change.
- The price is saved to the order when it is placed. A new price list doesn’t change old orders.

Does the client pay when the work is done or when they collect the item? The money is settled by pieces from `recipes/orders.ts`:

| Function | What it does | See it in |
|---|---|---|
| `owes`, `settleForm`, `settle` | How much is left, the payment fields in a task, and the settlement: paid, will pay later, paid in part, got a discount. If there is already a bill, that bill changes, so income is never recorded twice | `auto.ts`, `stay.ts`, `custom_made.ts` |
| `askPay` | Asks for payment, and if the money has already arrived, marks it in the same task | `events.ts`, `photo.ts` |
| `toPay` | The amount in a message. Nothing to pay? Not a word about money | `service_center.ts`, `custom_made.ts` |
| `dropPay` | On cancellation the bill is dropped, and an employee decides about money already taken | `repair.ts`, `events.ts` |
| `callOff` from `recipes/money.ts` | Canceling work that is paid in parts: unpaid bills are closed, and a refund can’t exceed what was received or be made twice | `sales.ts`, `travel.ts`, `agency.ts`, `law.ts` |
| `spendOn`, `spendFix` | An order’s expense and its correction | `logistics.ts`, `repair.ts` |

- An order can be canceled at any step. Wrap the work in `unless`, and the tasks close by themselves. Warn whoever was expecting the visit, and add `dropPay`.
- `firm: true` in `settleForm` keeps the price as it is: no discount, the rest becomes a debt. Use it when a technician takes the payment on site.

Need an invoice, a contract or a delivery note? `papers: samplePapers({ source: 'bases.zz_orders', bases: { … } }, { zz_invoice: { sample: 'invoice', name: 'Счёт за заказ', about: '…' } })` from `templates/paperwork.ts` builds the document for your tables. People print it with the **Documents** button in the record. Put the table with order items first in `bases`: the document’s table comes from it.

The client has to agree and pays in parts or every month? Use `recipes/terms.ts`:

| Function | What it does | See it in |
|---|---|---|
| `terms` | Terms for the client: “I agree”, “needs time”, “needs changes”, “no”. They answer by a personal link, or an employee records their words: whoever is first gives the answer | `agency.ts`, `law.ts` |
| `reply` | The same with your own answer options | `recruitment.ts` |
| `price`, `right`, `split` | Fields for the advance and the parts, a check of the numbers, and the invoices in “Payments”. Together they give exactly the full amount | `agency.ts`, `law.ts` |
| `howToPay`, `firstPay` | How to pay, in one sentence before the client agrees, and the first payment right after | `agency.ts`, `law.ts` |
| `nextMonth` | The next date in a month or several. The 31st does not turn into the 28th for good | `accounting.ts`, `rent.ts` |
| `say` | A message to the client. Whether it was sent is known to the employee’s task from `{{data.<id>_how}}` | `law.ts` |

- Mark a monthly invoice with the date it is issued for, and look for a row with that date before a new one. Then there is never a second invoice.
- Move the date in the record first, then give the task to a person: while they are busy, the new date already stands.
- A rollup field is recalculated a little later than the step. Need the number right away? Count the rows with `howMany`.

## Two businesses side by side

Booking processes have the same keys in all templates. A salon was installed, then a clinic: “Visit finished” is already there, and it is the salon’s. For the doctor to get the conclusion too, a template names its share:

```ts
visits: { who: 'doctor', whose: 'К врачу', options: visiting, bases },
```

`visiting` holds the same options as `visitRecipes`. If nobody changed the process by hand, the installation builds it again for both: questions and options add up, and each business gets its own steps only after visits to people with the `who` role. Was it changed? The process stays as it is, and the person sees a line about it before installing.

- Someone who works alone needs other options next to a neighbour: write them in `beside`. See `solo_practice.ts`.
- What cannot be told apart is not merged: two templates where a doctor sees people, or a booking that requires something of its own, like the pet’s name at a vet clinic. A warning stays there.
- Ordinary processes have a condition on a role too: `when('row.vi_master.@role', 'has', 'roles.doctor')`.

## A process for the library

One entry in the file of its group. No file for the group yet? Add it to `RECIPES` in `recipes/index.ts`.

```ts
// server/src/modules/config/recipes/support.ts
import { all, branch, choice, condition, field, must, task, when, workdays } from '../../../seed/processes.ts';
import { clientBase, CLIENTS, clients, def, kinds, roles } from '../templates/common.ts';
import { role } from '../templates/kit.ts';
import { book, type Recipe } from './book.ts';
import { tell } from './steps.ts';

const fields = { clients: clients() };
export const keepRecipes = ({ asks = 'desk' }: { asks?: string } = {}): Record<string, Recipe> => ({
  left_thing: {
    name: 'Клиент забыл вещь', about: 'Вещь не потеряется: клиенту пишут или звонят, пока её не заберут.', icon: 'package', kind: 'support', words: 'забытое находка потеряли оставил',
    def: def({
      title: 'Забытая вещь: {{data.lt_what}}', form: [field('lt_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('lt_what', 'Что забыли', 'text', must)],
      steps: [
        tell('lt_say', 'data.lt_client', 'Здравствуйте! Вы забыли у нас: {{data.lt_what}}. Мы сохранили, заходите.', task('lt_call', role(asks), 'звонит клиенту {{data.lt_client}}: {{data.lt_what}}', workdays(1))),
        task('lt_wait', role(asks), 'отдаёт вещь: {{data.lt_what}}', workdays(10), [field('lt_said', 'Забрали?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Нет', 'red')] })]),
        condition('lt_ok', 'Забрали?', branch('lt_yes', 'Да', all(when('data.lt_said', 'eq', 'yes'))), branch('lt_no', 'Нет', null, task('lt_boss', role('owner'), 'решает, что делать с вещью', workdays(3)))),
      ],
    }),
  },
});
export const keep = book('support', () => keepRecipes(), fields, () => ({
  kinds: kinds('support'), roles: roles('desk', 'owner'), bases: { clients: clientBase(fields.clients) },
}));
```

| Field | What to write |
|---|---|
| Key (`left_thing`) | The name in the catalog and the key of the process. Never repeated in books or templates |
| `about` | One sentence of benefit: what the person gets |
| `kind` | A type from `KINDS` in `common.ts` |
| `words` | Search words that are not in the name |
| `def` | The start, the form and the steps, in the same short notation as in templates |
| `asks` | Numbers and times that differ from company to company, see [below](#ask-for-a-number) |
| `hands` | Tables a role edits by hand when it is part of its task: `{ packer: ['stock_counts'] }`. A new role gets this permission right away |
| `every` | Any employee presses the button: the catalog offers to open the process to all roles right away |
| `first` | What to set up for the process to work when its steps do not show it. The catalog names the rest itself: people in roles, services for clients, the currency, the process this one starts |

The group is the first parameter of `book`: `sales`, `visits`, `clients`, `money`, `stock`, `people`, `papers`, `quality`, `support`, `tasks`. The last parameter holds the tables, roles, categories and accounts the steps refer to.

The function with options lets a template take the same process with another role. Role names are usually enough.

In a template a process has its own fields for the catalog: `group` (required, `null` keeps it out of the catalog), `gain` (a sentence of benefit when `about` says something else) and the same `asks`, `hands`, `every`, `first` and `words`. `self` is for a process the system starts instead of a person: write when that happens, and the catalog does not ask who gets the button.

### Ask for a number

An approval limit, a time to answer or the hour of a summary differ from company to company. Do not hard-code them: the catalog asks when it creates the draft. The usual answer is what the steps already hold.

```ts
asks: {
  limit: LIMIT('po_big'),                                                            // the limit from fromLimit
  days: { name: 'За сколько дней до срока напомнить', at: 'start.shift.n', max: 60 },
  time: { name: 'Во сколько присылать', kind: 'time', at: 'start.time' },
},
```

| Field | What to write |
|---|---|
| `name`, `hint` | The question and a hint |
| `at` | Where the number is: `start.shift.n`, `start.time`, `<step>.due.n`, `<form field>.default.value`. The limit of the first branch: `over('step')`, a share of requests: `share('step')` |
| `kind` | `number` (the default), `money` or `time` |
| `min`, `max` | The bounds. Usually from zero |

Never name such a number in `about`: people enter their own, and the description stops being true. The story about the steps in the catalog changes by itself. In the API and for the AI agent this is `numbers`: `{ "limit": 500000 }`, money in hundredths.

## Rules

- Field keys start with their own two-letter prefix and are never repeated: not in another table, nor among steps and form fields. `cl_`, `sv_`, `gd_`, `pm_`, `vi_` are taken by the shared tables, `ld_`, `rw_`, `cp_`, `ab_`, `tm_`, `de_` and every prefix from the table above by the tables in `recipes`.
- A condition on a list names the option by its key: `when('vi_status', 'eq', 'came')`. A company has other keys, the catalog finds its option by the label.
- Before a process creates a record in a shared table, it looks for one: a `record` step with `op: 'find'` and a condition on the phone. Otherwise a second enquiry makes a second client, and in a table with a unique field the request stops. See `lead_new` in `recipes/sales.ts`.
- “Only once” is marked by a separate field that only the process sets, like `pm_booked` in payments: it holds the amount that went to income, and shows if the payment was corrected later. People change dates and statuses themselves.
- When a person who came by link has to read the outcome, finish with `say` from `seed/processes.ts`: “You are booked. See you soon”.
- Clients are written to with `tell`: the “Failed” branch holds a task for a person. Otherwise the process cannot be published until email is connected.
- In delicate matters names, health and reasons stay out of request titles and notifications: they show on a phone screen.
- A start on a date gets `missed: true` when a record entered late must not be skipped.
- Whatever may not add up is checked before stock or money changes.
- No countries, taxes or currencies. Amounts in examples are in the company’s main currency.
- A file starts with the comment `// Перевод: trDeep.` Put the translations into the [dictionary](language.md).
- Pass a shared function the whole phrase, not a piece of it: a string like `` `исправляет: ${name}` `` never gets translated. `node server/scripts/lang/collect.mjs loose` lists them.
- Plain words. “Approves the purchase”, not “Initiates the procedure”.

## Check it

```sh
cd server
node --test test/config-templates.test.ts
node --test test/config-together.test.ts
node --test test/config-pairs-*.test.ts
node --test test/catalog*.test.ts
node --test test/templates-catalog.test.ts
```

The first installs hidden templates and runs requests. The second compares addresses and names. The third installs every template into an empty system, publishes its processes and then tries all the others on top. The fourth creates every catalog process in an empty system, in a system with similar tables of its own and with no answers at all. The fifth looks at the cards and the search. Your template gets into all of them by itself.

The last test is yours to write: `test/business-<group>.test.ts`. In it every process runs to the end with people in the right roles, not with the administrator. The stand for it is `test/business-kit.ts`, a sample is `test/business-common.test.ts`:

```ts
const s = await Stand.of('solo_practice', ['practitioner', 'helper'], { examples: true });
assert.deepEqual(await s.issues(), []);
await s.link('visit_link', { … });
await s.move('visits', visit.id, 'vi_at', 23);
await s.tick();
await s.done(s.as.helper, 'напоминает клиенту о записи', { br_said: 'yes' });
assert.deepEqual(await s.money(), [['income', 5_000_00]]);
assert.deepEqual(await s.broken(), []);
```

`Stand.shelf(['cash_out'], ['accountant'], { numbers: { cash_out: { limit: 0 } } })` installs processes from the catalog: it creates them the way the button does and publishes them. `worker` adds an employee who may start the named ones.

`link` submits a request as a client, `move` moves the date of a record, `tick` checks the dates, `done` completes a task, `phone()` connects a channel. Without one every message takes the “Failed” branch. Check what people must not see as well: `s.rows('visits', s.as.helper)` reads the table through their eyes.
