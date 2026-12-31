# Добавить шаблон

В системе два каталога. **Шаблоны** это дела целиком: роли, базы, процессы, отчёты. Каталог процессов это отдельные процессы, их берут по одному кнопкой **Из каталога**. Процессы шаблонов попадают во второй каталог сами, второй раз их не пишут.

| Папка | Что в ней |
|---|---|
| `server/src/modules/config/templates` | Дела. `kit.ts`: запись шаблона, `common.ts`: общие базы, поля и роли, `index.ts`: список |
| `server/src/modules/config/recipes` | Общие процессы, по файлу на группу. `book.ts`: запись, `index.ts`: список |
| `shared/src/config/catalog.ts` | Группы обоих каталогов, «что подключить потом», поиск |

Ничего, кроме этих папок и словаря, менять не нужно: экраны, API и ИИ-агент возьмут новое сами.

## Дело целиком

Шаблон это объект с описанием и функцией `parts`, которая возвращает обычный [документ настройки](../admin/changes.md). Рабочий пример:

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

Потом добавьте его в `BUILTIN` в `templates/index.ts`. Порядок там это порядок внутри группы.

| Поле | Что писать |
|---|---|
| `id` | Латиницей. После выпуска не меняется |
| `name`, `about` | Название и одна-две фразы, что будет происходить |
| `group` | Группа из `BUSINESS_GROUPS`: `trade`, `beauty`, `health`, `learning`, `craft`, `auto`, `realty`, `service`, `travel`, `solo`, `addon` |
| `words` | Обычные слова через пробел, по которым ищут: как люди сами называют это дело. Окончания и опечатки поиск понимает |
| `fits` | Кому ещё подойдёт. Если нашлось по такому слову, человек увидит эту строку |
| `lacks` | Чего здесь нет. Честно: касса, налоги, обязательные формы страны |
| `later` | Что подключить потом: `mail`, `telegram`, `sms`, `site`, `pay` |
| `was` | Прежние адреса своих баз и ролей, если вы их поменяли: `['bases.ws_clients']` |
| `hidden` | Адрес, по которому видно, что шаблон уже ставили. С ним шаблон видят только такие компании |

## Общие базы и роли

Два шаблона рядом не должны дать двух «Клиентов». Поэтому клиенты, услуги, товары и оплаты берутся из `common.ts`:

- `clientBase(clients(client.address, client.from))`: имя, телефон, почта и заметка есть всегда, остальное по выбору. Своё поле дописывают там же: `clients(field('nl_skin', 'Аллергия', 'text'))`;
- `serviceBase(services())`, `goodsBase(goods(good.min))`, `paymentBase(payments())` устроены так же;
- общее поле можно сделать строже, назвав его ещё раз: `goods({ ...good.price, ...must })`. Название и вид при этом не меняют;
- `roles('manager', 'desk', 'owner')`: общие роли. Права у каждого шаблона свои, они складываются;
- `kinds(…)` и `categories(…)`: виды процессов и статьи;
- `nameOnly`: права того, кому контакты клиента не нужны. В базе, которую компания вела сама, такая роль не увидит и полей, о которых шаблон не знает.

Своя роль получает своё название: два разных ключа с одним названием система не примет. Роль с названием «Администратор» заводить нельзя.

При установке шаблон узнаёт то, что уже есть: по адресу, потом по прежнему адресу из `WAS`, потом по процессу, который уже работает, потом по названию на любом языке и по виду. Телефон и почту узнаёт и по одному виду. Добавляется только недостающее. Роль с таким же ключом, но без следов шаблона остаётся чужой: «Head» компания могла завести сама. Поменяли адрес, который уже вышел? Впишите прежний в `WAS`, иначе у старых компаний появится вторая база.

## Процесс в библиотеку

Одна запись в файле своей группы. Нового файла группы ещё нет: добавьте его в `RECIPES` в `recipes/index.ts`.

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

| Поле | Что писать |
|---|---|
| Ключ (`complaint`) | Имя в каталоге и ключ процесса. Не повторяется ни в книгах, ни в шаблонах |
| `about` | Одна фраза пользы: что человек получит |
| `kind` | Вид из `KINDS` в `common.ts` |
| `words` | Слова для поиска, которых нет в названии |
| `def` | Запуск, форма и шаги той же короткой записью, что и в шаблонах |

Группа это первый параметр `book`: `sales`, `visits`, `clients`, `money`, `stock`, `people`, `papers`, `quality`, `support`, `tasks`. Последний параметр: базы, роли, статьи, счета, на которые ссылаются шаги.

Нужен тот же процесс в своём шаблоне? Возьмите его из книги `recipes/money.ts`: `processes: { ...recipe(money, 'payment_in') }`. Базы, роли и статьи, на которые он ссылается, должны быть и в шаблоне.

В шаблоне у процесса есть два поля для каталога: `group` (обязательное, `null`: в каталог не попадает) и `gain` (фраза пользы, если `about` о другом).

## Правила

- Ключи полей начинаются со своей приставки из двух букв и нигде не повторяются: ни в другой базе, ни среди шагов и полей форм. `cl_`, `sv_`, `gd_`, `pm_` заняты общими базами.
- Условие по списку называет вариант по ключу: `when('nv_status', 'eq', 'done')`. У компании ключи другие, каталог подберёт её вариант по подписи.
- Прежде чем создать строку в общей базе, процесс ищет её: шаг `record` с `op: 'find'` и условием по телефону. Иначе второе обращение даст второго клиента, а в базе с полем без повторов заявка остановится. Образец: `lead_new` в `recipes/sales.ts`.
- «Один раз» помечают отдельным полем, которое ставит только процесс, как `pm_booked` у оплат. Дату и статус человек меняет и сам.
- Старт по дате получает `missed: true`, если пропустить строку, которую внесли поздно, нельзя.
- Всё, что может не сойтись, проверяют до того, как менять остаток или деньги.
- Никаких названий стран, налогов и валют. Суммы в примерах пишутся в основной валюте компании.
- Файл начинается с комментария `// Перевод: trDeep.` Тексты на русском, перевод кладут в [словарь](language.md).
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
