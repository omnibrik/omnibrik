# Добавить шаблон

В системе два каталога. **Шаблоны** это дела целиком: роли, базы, процессы, отчёты. Каталог процессов это отдельные процессы, их берут по одному кнопкой **Из каталога**. Процессы шаблонов попадают во второй каталог сами, второй раз их не пишут.

| Папка | Что в ней |
|---|---|
| `server/src/modules/config/templates` | Дела. `kit.ts`: запись шаблона, `common.ts`: общие базы, поля и роли, `index.ts`: список |
| `server/src/modules/config/recipes` | Общие процессы, по файлу на группу. `book.ts`: запись, `index.ts`: список |
| `shared/src/config/catalog.ts` | Группы обоих каталогов, «что подключить потом», поиск |

Ничего, кроме этих папок и словаря, менять не нужно: экраны, API и ИИ-агент возьмут новое сами.

## Дело целиком

Шаблон это объект с описанием и функцией `parts`, которая возвращает обычный [документ настройки](../admin/changes.md). Рабочий пример, студия маникюра. Почти всё в нём общее: свои здесь два поля, один вопрос в форме и права.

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

Потом добавьте его в `BUILTIN` в `templates/index.ts`. Порядок там это порядок внутри группы.

| Поле | Что писать |
|---|---|
| `id` | Латиницей. После выпуска не меняется |
| `name`, `about` | Название и одна-две фразы, что будет происходить |
| `group` | Группа из `BUSINESS_GROUPS`: `trade`, `beauty`, `health`, `learning`, `craft`, `auto`, `realty`, `service`, `travel`, `solo`, `addon` |
| `words` | Обычные слова через пробел, по которым ищут: как люди сами называют это дело. Окончания и опечатки поиск понимает |
| `fits` | Кому ещё подойдёт. Если нашлось по такому слову, человек увидит эту строку |
| `lacks` | Чего здесь нет. Честно: касса, налоги, обязательные формы страны |
| `examples` | Примеры строк, см. [ниже](#примеры-строк) |
| `later` | Что подключить потом: `mail`, `telegram`, `sms`, `site`, `pay` |
| `was` | Прежние адреса своих баз и ролей, если вы их поменяли: `['bases.ws_clients']` |
| `hidden` | Адрес, по которому видно, что шаблон уже ставили. С ним шаблон видят только такие компании |

## Примеры строк

Пустой список услуг человека останавливает: без услуги клиента не записать. Поэтому шаблон может принести первые строки.

```ts
examples: { price_list: [{ sv_name: 'Маникюр', sv_minutes: 60, sv_open: true }, { sv_name: 'Педикюр', sv_minutes: 90, sv_open: true }] },
```

Ключ это база шаблона, внутри строки по ключам полей. Вариант списка пишут ключом, связь названием строки: `{ zz_service: ['Маникюр'] }`. Базу, на которую ссылаются, ставят раньше.

- До установки человек видит список и отметку **Добавить примеры, их можно поправить или удалить**. Она стоит сразу, снять её можно.
- Строки появляются от имени того, кто ставит, с его правами. Процессы они не запускают.
- В базу, где строки уже есть, примеры не добавляются. Поэтому вторая установка ничего не удваивает.
- Откат установки убирает примеры, которых никто не касался. Поправленный или уже нужный другой строке останется.
- Без цен, без людей и без выдуманных клиентов. Только то, что почти каждому пригодится: услуги с минутами, этапы, статьи.

То же поле `examples` есть в файле настройки. API ставит примеры по `examples: true` в `config.plan` и `config.apply`, ИИ-агент добавляет их сам, если его об этом не попросили наоборот и у ключа есть право менять строки.

## Общие базы и роли

Два шаблона рядом не должны дать двух «Клиентов». Поэтому клиенты, услуги, товары и оплаты берутся из `common.ts`:

- `clientBase(clients(client.address, client.from))`: имя, телефон, почта и заметка есть всегда, остальное по выбору. Своё поле дописывают там же: `clients(field('nl_skin', 'Аллергия', 'text'))`;
- `serviceBase(services())`, `goodsBase(goods(good.min))`, `paymentBase(payments())` устроены так же;
- `visitBase(visits(visitTime()))`: записи на время. `visitTime()` подойдёт тому, кто принимает один, `visitTime({ by: 'vi_master', roles: ['roles.master'] })` тем, у кого несколько мастеров. Длительность берётся из услуги. Мастер сам отвечает за свою запись, поэтому с правом «Свои» видит только своих. Чтобы клиенту предлагали только тех, кто умеет эту услугу, возьмите `services(service.who)` и `serviceWho: ['sv_who']`;
- `seen(['owner'], 'paid', 'debts', 'visits', 'services')`: общие отчёты. Отчёт узнают по названию, одинаковые берут отсюда;
- общее поле можно сделать строже, назвав его ещё раз: `goods({ ...good.price, ...must })`. Название и вид при этом не меняют;
- `roles('manager', 'desk', 'owner')`: общие роли. Права у каждого шаблона свои, они складываются;
- `kinds(…)` и `categories(…)`: виды процессов и статьи;
- `nameOnly`: права того, кому контакты клиента не нужны. В базе, которую компания вела сама, такая роль не увидит и полей, о которых шаблон не знает.

Своя роль получает своё название: два разных ключа с одним названием система не примет. Роль с названием «Администратор» заводить нельзя.

При установке шаблон узнаёт то, что уже есть: по адресу, потом по прежнему адресу из `WAS`, потом по процессу, который уже работает, потом по названию на любом языке и по виду. Телефон и почту узнаёт и по одному виду. Добавляется только недостающее. Роль с таким же ключом, но без следов шаблона остаётся чужой: «Head» компания могла завести сама. Поменяли адрес, который уже вышел? Впишите прежний в `WAS`, иначе у старых компаний появится вторая база.

## Готовые процессы в своём шаблоне

Прежде чем писать процесс, посмотрите в `recipes`. Подходит как есть? `processes: { ...recipe(money, 'payment_in') }`. Нужна другая роль, свои поля или лишний шаг? `tuned` собирает его с настройками: `...tuned(visitRecipes({ desk: 'helper' }), bases, 'visit_remind')`. Базы, роли, статьи и виды, на которые процесс ссылается, должны быть и в шаблоне.

| Функция | Процессы | Что настроить |
|---|---|---|
| `visitRecipes` | `visit_link` запись по ссылке, `visit_desk` записать клиента, `visit_remind` напомнить, `visit_close` визит закончен и оплата, `visit_missed` не пришёл, `visit_cancel` отмена освобождает время, `visit_again` пора прийти снова, `visit_share` процент исполнителю | Роли, один мастер или несколько, свои вопросы в записи (`ask`), свои поля и шаги в конце визита (`close`), правило отмены (`rule`), `quiet`: без имён в названиях, `family`: один телефон на семью, `askDesk`: вопрос только своим, `sum`: сумма в самой записи, без неё нет процента, `every`: день следующего визита из услуги, `lost`: кто не пришёл, того назавтра позовёт `visit_again`, `booked`: что сделать сразу после записи, например завести карточку питомца |
| `classRecipes` | `class_week` расписание составляется само, `class_link` запись на занятие по ссылке, `class_desk` записать на занятие, `class_remind` напомнить, `class_done` кого не было и плата ведущему, `class_off` отмена занятия, `class_free` место из листа ожидания, `class_trial` после пробного | Роли, как приходят (`how`), `family`: записывают ребёнка, `queue`: лист ожидания, `seated`: что сделать, когда место досталось (найти абонемент), `roster`: постоянный состав группы, `mark`: свои поля и шаги после занятия |
| `salesRecipes` | `lead_new` новая заявка, `lead_stuck` зависшая заявка | Кто отвечает и за сколько, свои вопросы (`ask`), что завести после договорённости (`won`) |
| `moneyRecipes` | `payment_in` оплата пришла, `payment_remind` напомнить, `payment_late` просрочена, `payment_parts` частями, `payment_ok` согласовать расход | Роли, статья дохода, `refused`: что сделать, если платить отказались |
| `clientRecipes` | `client_back` вернуть давнего клиента, `review_ask` попросить отзыв | Роли, через сколько дней, текст, `booked`: не звать тех, кто уже записан |
| `supportRecipes` | `complaint` жалоба | Роли |

Для записи клиенту нужны свои поля, готовый набор: `clients(...visitClient)`. `cl_last`, «Был последний раз», ставит `visit_close`. В деле без записей добавьте этот шаг туда, где заказ закончен, иначе `client_back` не от чего считать.

Куски, из которых собраны эти процессы, лежат в `recipes/steps.ts`:

- `withClient` находит клиента по телефону или заводит нового;
- `tell` пишет клиенту, а если писать некуда, ставит задачу человеку. С ним шаблон работает в первый день, без почты и мессенджеров;
- `invite` и `callBack` зовут клиента снова: сообщением или звонком;
- `onDate` следит за датой в любой базе: договор, абонемент, полис, следующий звонок по сделке. Нужны база, поле, срок и варианты ответа. Новая дата заведёт процесс снова;
- `fromLimit` просит согласие только на крупное, порог к нему спрашивает `LIMIT`;
- `howMany` считает строки базы, `count` считает по формуле. Ответ лежит в `data.<id>`;
- `board` и `calendar` добавляют новой базе доску и календарь.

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

Ещё в библиотеке есть процессы без настроек. Их берут как есть, а их базы подключают в свой шаблон, чтобы рядом не появилось вторых «Поставщиков»:

| Файл | Процессы | Базы и приставки |
|---|---|---|
| `suppliers.ts` | `new_supplier` новый поставщик, `stock_count` инвентаризация | `suppliers` `spl_`, `stock_counts` `stc_` |
| `spending.ts` | `expense_back` возмещение, `cash_out` под отчёт, `supplier_bill` счёт поставщика, `regular_payment` регулярный платёж | `cash_given` `csg_`, `supplier_bills` `sbl_`, `regular_payments` `rgl_` |
| `team.ts` | `trip` командировка, `candidate` кандидат, `new_hire` приём, `probation` испытательный срок, `staff_review` оценка, `birthday_staff` день рождения | `trips` `trp_`, `candidates` `cdt_`, `staff_talks` `stk_` |
| `approvals.ts` | `document_ok` документ, `contract_ok` договор, `contract_end` договор заканчивается, `general_request` общая заявка | `company_papers` `cpr_`, `contracts` `ctr_` |
| `quality.ts` | `day_open` и `day_close` чек-листы, `morning` сводка, `incident` происшествие, `spot_check` выборочная проверка | `day_checks` `dch_`, `incidents` `inc_`, `jobs` `jbs_` |
| `helpdesk.ts` | `ticket` вопрос по ссылке, `ticket_chat` вопрос из переписки, `broken` сломалось, `maintenance` обслуживание, `gear_out` выдать и вернуть | `tickets` `tck_`, `gear` `ger_` |
| `projects.ts` | `project_start` запуск проекта, `meeting` встреча, `publication` публикация, `week_answer` и `week_report` отчёт за неделю | `meeting_notes` `mno_`, `posts` `pst_`, `week_reports` `wrp_` |
| `care.ts` | `client_start` первые шаги, `refund` возврат, `birthday_client` день рождения | `returns` `rfn_` |
| `events.ts` | `intake` анкета, `event_join` и `event_remind` мероприятие, `waitlist` лист ожидания | `intake_forms` `itk_`, `happenings` `hpn_`, `event_guests` `egu_`, `waiting_list` `wtl_` |
| `classes.ts` | процессы `class_*` из таблицы выше | `groups` `grp_`, `lessons` `lsn_`, `attendance` `att_` |

Дело чинит вещи или сдаёт их на дни? Путь заказа собирают из готовых кусков:

| Файл | Функции | Где посмотреть |
|---|---|---|
| `fixing.ts` | `fixFields` поля заказа, `intake` и `accepted` приёмка, `fixFlow` осмотр, цена, согласие клиента, работа, выдача и оплата, `partFields` и `partFlow` заказ запчасти | `auto.ts`, `service_center.ts` |
| `bookings.ts` | `bookFields` и `payFor` поля брони, `bookByLink` и `bookByHand` бронь на свободные дни, `holdFlow` предоплата к сроку, `freeFlow` отмена и возврат денег, `longer` продление, `take` и `takeForm` оплата | `rental.ts`, `stay.ts` |

- Поля называются одинаково, меняется приставка: `wr_status`, `aor_status`. Свои поля и вопросы ставьте рядом.
- `turn: true` в `Days` значит, что в день выезда уже можно заехать следующему. У проката этот день занят.
- Процент мастеру правило комиссии берёт из `data.<приставка>_share`: это работа без запчастей.

Дело продаёт товар? Остаток один на все шаблоны, поэтому меняют его только шаги из `recipes/goods.ts`:

| Функция | Что делает | Где посмотреть |
|---|---|---|
| `goodsRecipes` | Готовые процессы: `stock_arrival` приход, `stock_sale` продажа, `stock_off` списание, `stock_check` что пора заказать | `shop.ts`, `bricks.ts` |
| `lineFields`, `lineForm`, `addLines` | База с составом заказа, пять строк «товар и количество» в форме, запись их в заказ | `shop.ts` |
| `reserve` | Отложить товар и посчитать сумму. Не хватило: сотрудник решает, ждать, отправить без него или отменить | `shop.ts`, `wholesale.ts` |
| `giveLines`, `giveBack` | Вернуть на полку весь заказ или одну вещь | `shop.ts` |
| `payFirst`, `dropPay` | Ждать оплату до названного дня. Отмена: счёт снят, а о взятых деньгах решает сотрудник | `wholesale.ts`, `events.ts` |

- У товара с пустым остатком склад не ведут: торт на заказ откладывается без счёта.
- Цена попадает в заказ в момент, когда его оформили. Новый прайс старые заказы не меняет.

Нужны счёт, договор или накладная? `papers: samplePapers({ source: 'bases.zz_orders', bases: { … } }, { zz_invoice: { sample: 'invoice', name: 'Счёт за заказ', about: '…' } })` из `templates/paperwork.ts` соберёт документ под ваши базы. Его печатают кнопкой **Документы** в карточке. База с составом заказа в `bases` стоит первой: из неё берётся таблица.

Клиент должен согласиться, а платит частями или каждый месяц? Для этого есть `recipes/terms.ts`:

| Функция | Что делает | Где посмотреть |
|---|---|---|
| `terms` | Условия клиенту: «согласен», «подумаю», «нужно изменить», «нет». Он отвечает по личной ссылке, или его слова записывает сотрудник: кто первый, того и ответ | `agency.ts`, `law.ts` |
| `reply` | То же с вашими вариантами ответа | `recruitment.ts` |
| `price`, `right`, `split` | Поля предоплаты и частей, проверка чисел, сами счета в «Оплатах». Вместе они дают ровно всю сумму | `agency.ts`, `law.ts` |
| `nextMonth` | Следующая дата через месяц или несколько. 31 число не превращается в 28-е навсегда | `accounting.ts`, `rent.ts` |
| `say` | Сообщение клиенту. Ушло оно или нет, задача сотруднику узнает из `{{data.<id>_how}}` | `law.ts` |

- Счёт за месяц отмечайте датой, за которую он выставлен, и перед новым счётом ищите строку с этой датой. Тогда второго не будет.
- Сначала сдвиньте дату в карточке, потом давайте задачу человеку: пока он занят, срок уже новый.
- Сводное поле пересчитывается чуть позже шага. Нужно число сразу? Посчитайте строки через `howMany`.

## Процесс в библиотеку

Одна запись в файле своей группы. Нового файла группы ещё нет: добавьте его в `RECIPES` в `recipes/index.ts`.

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

| Поле | Что писать |
|---|---|
| Ключ (`left_thing`) | Имя в каталоге и ключ процесса. Не повторяется ни в книгах, ни в шаблонах |
| `about` | Одна фраза пользы: что человек получит |
| `kind` | Вид из `KINDS` в `common.ts` |
| `words` | Слова для поиска, которых нет в названии |
| `def` | Запуск, форма и шаги той же короткой записью, что и в шаблонах |
| `asks` | Числа и время, которые у каждого свои, см. [ниже](#спросить-число) |
| `hands` | Какие базы роль правит руками, если это часть её задачи: `{ packer: ['stock_counts'] }`. Новая роль получит такое право сразу |

Группа это первый параметр `book`: `sales`, `visits`, `clients`, `money`, `stock`, `people`, `papers`, `quality`, `support`, `tasks`. Последний параметр: базы, роли, статьи, счета, на которые ссылаются шаги.

Функция с настройками нужна, чтобы тот же процесс взяли в шаблон под другой ролью. Обычно хватает имён ролей.

В шаблоне у процесса есть свои поля для каталога: `group` (обязательное, `null`: в каталог не попадает), `gain` (фраза пользы, если `about` о другом) и те же `asks` и `hands`.

### Спросить число

Порог согласования, срок ответа, время сводки у каждой компании свои. Не зашивайте их: каталог спросит, когда создаёт черновик. Обычный ответ это то, что уже стоит в шагах.

```ts
asks: {
  limit: LIMIT('po_big'),                                                            // порог из fromLimit
  days: { name: 'За сколько дней до срока напомнить', at: 'start.shift.n', max: 60 },
  time: { name: 'Во сколько присылать', kind: 'time', at: 'start.time' },
},
```

| Поле | Что писать |
|---|---|
| `name`, `hint` | Вопрос и подсказка |
| `at` | Где стоит число: `start.shift.n`, `start.time`, `<шаг>.due.n`, `<поле формы>.default.value`. Порог первой ветки: `over('шаг')`, доля заявок: `share('шаг')` |
| `kind` | `number` (так, если не написать), `money` или `time` |
| `min`, `max` | Границы. Обычно от нуля |

В `about` такое число не называют: человек впишет своё, и описание станет неправдой. Рассказ о шагах в каталоге меняется сам. В API и у ИИ-агента это `numbers`: `{ "limit": 500000 }`, деньги в сотых долях.

## Правила

- Ключи полей начинаются со своей приставки из двух букв и нигде не повторяются: ни в другой базе, ни среди шагов и полей форм. `cl_`, `sv_`, `gd_`, `pm_`, `vi_` заняты общими базами, `ld_`, `rw_`, `cp_`, `ab_`, `tm_`, `de_` и все приставки из таблицы выше базами из `recipes`.
- Условие по списку называет вариант по ключу: `when('vi_status', 'eq', 'came')`. У компании ключи другие, каталог подберёт её вариант по подписи.
- Прежде чем создать строку в общей базе, процесс ищет её: шаг `record` с `op: 'find'` и условием по телефону. Иначе второе обращение даст второго клиента, а в базе с полем без повторов заявка остановится. Образец: `lead_new` в `recipes/sales.ts`.
- «Один раз» помечают отдельным полем, которое ставит только процесс, как `pm_booked` у оплат. Дату и статус человек меняет и сам.
- Клиенту пишут через `tell`: в ветке «Не вышло» стоит задача человеку. Иначе без подключённой почты процесс не опубликовать.
- Имя, здоровье и причину обращения не пишут в названиях заявок и уведомлениях, если дело деликатное: их видно на экране телефона.
- Старт по дате получает `missed: true`, если пропустить строку, которую внесли поздно, нельзя.
- Всё, что может не сойтись, проверяют до того, как менять остаток или деньги.
- Никаких названий стран, налогов и валют. Суммы в примерах пишутся в основной валюте компании.
- Файл начинается с комментария `// Перевод: trDeep.` Тексты на русском, перевод кладут в [словарь](language.md).
- Общей функции передают готовую фразу целиком, а не кусок: строка вида `` `исправляет: ${name}` `` в перевод не попадёт. Такие показывает `node server/scripts/lang/collect.mjs loose`.
- Простые слова. «Согласует закупку», а не «Инициирует процедуру».

## Проверить

```sh
cd server
node --test test/config-templates.test.ts
node --test test/config-together.test.ts
node --test test/catalog.test.ts
node --test test/templates-catalog.test.ts
```

Первый ставит каждый шаблон на пустую систему и публикует его процессы. Второй ставит все пары и сверяет адреса. Третий создаёт каждый процесс каталога на пустой системе и на системе с похожими чужими базами. Четвёртый смотрит карточки и поиск. Ваш шаблон попадает во все четыре сам.

Пятый тест вы пишете сами: `test/business-<группа>.test.ts`. В нём каждый процесс проходит до конца под людьми нужных ролей, а не под администратором. Стенд для этого в `test/business-kit.ts`, образец в `test/business-common.test.ts`:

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

Процессы каталога ставит `Stand.shelf(['cash_out'], ['accountant'], { numbers: { cash_out: { limit: 0 } } })`: создаёт их так же, как кнопка, и публикует. `worker` заводит сотрудника с правом запускать названное.

`link` подаёт заявку как клиент, `move` двигает дату строки, `tick` проверяет даты, `done` выполняет задачу, `phone()` подключает канал связи. Пока его нет, все сообщения идут по ветке «Не вышло». Проверьте и то, чего человек видеть не должен: `s.rows('visits', s.as.helper)` читает базу его глазами.
