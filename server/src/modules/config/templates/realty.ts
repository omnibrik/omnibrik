// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Агентство недвижимости. Покупатель и собственник это один и тот же «Клиент»: кто продаёт, часто тут же ищет новое жильё.
import type { Condition, FieldDef, Filter } from '@crm/shared/fields';
import type { Executor, FormField, Operand, Step } from '@crm/shared/process';
import { by, calc, count, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, any, back, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { mineOr, moneyRecipes } from '../recipes/money.ts';
import { aboutUs, aboutUsSet, byRole, calling, callMe, findClient } from '../recipes/pipeline.ts';
import { howMany, notToday, onDate, onlyMail, tell, weekly } from '../recipes/steps.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, PAYMENTS, payments, roles, seen } from './common.ts';
import { base, CORE, keep, lead, look, own, process, role, run, views, type Builtin } from './kit.ts';

const HOMES = 'bases.homes';
const SHOWINGS = 'bases.showings';
const sides = [choice('buy', 'Купить', 'green'), choice('rent', 'Снять', 'blue'), choice('sell', 'Продать', 'gold'), choice('let', 'Сдать', 'violet')];
/** Кто ищет жильё и кто его предлагает. Одно и то же условие стоит в карточке, в форме и в шагах. */
const seeks = (f: string): Filter => any(when(f, 'has', 'buy'), when(f, 'has', 'rent'));
const offers = (f: string): Filter => any(when(f, 'has', 'sell'), when(f, 'has', 'let'));
const REASONS = [choice('price', 'Дорого', 'gold'), choice('other', 'Купил у других', 'red'), choice('silent', 'Не дозвонились', 'slate'), choice('mind', 'Передумал', 'violet'), choice('empty', 'Не нашли подходящего', 'teal')];

/** Чем закончился показ и что смутило: одни и те же варианты в базе и в задаче агента. */
const ENDS = [choice('done', 'Прошёл⟨показ⟩', 'green'), choice('missed', 'Не пришли', 'red'), choice('cancel', 'Отменён', 'slate')];
const DOUBTS = [choice('price', 'Цена', 'gold'), choice('state', 'Состояние', 'red'), choice('area', 'Район', 'teal'), choice('plan', 'Планировка', 'violet'), choice('papers', 'Документы', 'slate'), choice('none', 'Ничего, понравилось', 'green')];

const people = clients(
  client.from, client.agree, field('rb_side', 'Что нужно', 'multi', { options: sides, hint: 'Можно и продать, и купить' }),
  field('rb_stage', 'Этап поиска', 'list', { options: [choice('new', 'Новый', 'slate'), choice('look', 'Подбираем', 'gold'), choice('show', 'Ходит на показы', 'blue'), choice('deal', 'Бронь и сделка', 'violet'), choice('won', 'Купил или снял', 'green'), choice('lost', 'Отказался', 'red')] }),
  field('rb_budget', 'Бюджет до', 'money', { showWhen: seeks('rb_side') }), field('rb_rooms', 'Комнат от', 'number', { showWhen: seeks('rb_side') }), field('rb_area', 'Где ищет', 'text', { showWhen: seeks('rb_side') }),
  field('rb_want', 'Что важно', 'long', { hint: 'Этаж, ремонт, школа рядом, срок' }), field('rb_step', 'Следующий шаг', 'text'), field('rb_day', 'Когда следующий шаг', 'date', { hint: 'В этот день придёт задача' }),
  field('rb_why', 'Почему отказался', 'list', { showWhen: all(when('rb_stage', 'eq', 'lost')), options: REASONS }),
);
const homes: FieldDef[] = [
  field('ho_name', 'Объект⟨недвижимость⟩', 'text', { ...must, hint: 'Адрес или дом и номер квартиры' }),
  field('ho_kind', 'Что это', 'list', { options: [choice('flat', 'Квартира', 'blue'), choice('new', 'Новостройка', 'teal'), choice('house', 'Дом⟨вид объекта⟩', 'green'), choice('land', 'Участок', 'gold'), choice('biz', 'Коммерция', 'violet'), choice('garage', 'Гараж или парковка', 'slate')] }),
  field('ho_deal', 'Сделка', 'list', { ...must, initial: { value: 'sell' }, options: [choice('sell', 'Продажа', 'gold'), choice('let', 'Аренда', 'blue')] }),
  field('ho_status', 'Статус', 'list', { initial: { value: 'prep' }, options: [choice('prep', 'Готовим', 'slate'), choice('open', 'Показываем', 'green'), choice('hold', 'Бронь', 'gold'), choice('done', 'Продан или сдан', 'blue'), choice('off', 'Снят⟨с показа⟩', 'red')], hint: 'Поставили «Показываем», и агенты сразу узнают, кому он подходит' }),
  field('ho_price', 'Цена', 'money'), field('ho_rooms', 'Комнат', 'number'), field('ho_size', 'Площадь', 'number'), field('ho_area', 'Район', 'text'),
  field('ho_owner', 'Собственник', 'link', { linkBaseId: CLIENTS }), field('ho_who', 'Агент объекта', 'user', { owner: true, initial: { ref: 'me' } }), field('ho_until', 'Договор с собственником до', 'date'), field('ho_only', 'Продаём только мы', 'bool'), field('ho_hold', 'Бронь до', 'date'), field('ho_told', 'О какой цене сообщили агентам', 'money', { hint: 'Ставит подбор покупателей. Цена станет ниже, и он сработает снова' }),
  field('ho_shown', 'Показов', 'rollup', { linkBaseId: SHOWINGS, via: 'sh_home', op: 'count', where: all(when('sh_status', 'eq', 'done')), partial: true }), field('ho_about', 'Описание', 'long'), field('ho_files', 'Фото и план', 'file'),
];
const showings: FieldDef[] = [
  field('sh_name', 'Показ', 'text', { ...must, hint: 'Объект и имя клиента' }), field('sh_home', 'Объект⟨недвижимость⟩', 'link', { linkBaseId: HOMES }), field('sh_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('sh_at', 'Когда', 'datetime', must), field('sh_who', 'Кто показывает', 'user', { owner: true, initial: { ref: 'me' } }),
  field('sh_status', 'Как прошёл', 'list', { initial: { value: 'wait' }, options: [choice('wait', 'Назначен⟨показ⟩', 'gold'), choice('sure', 'Подтверждён', 'blue'), ...ENDS] }),
  field('sh_said', 'Что сказал клиент', 'long'),
  field('sh_minus', 'Что смутило', 'multi', { options: DOUBTS }),
];
const bases: Record<string, FieldDef[]> = { clients: people, homes, showings, payments: payments() };

/** Дальше 10 % от цены разница всё равно обсуждается: такой объект показывают, а не прячут. */
const NEAR = '1.1';
const realtor = byRole('realtor');
const agentOf = (r: string): Executor => ({ kind: 'ref', ref: r, otherwise: realtor });
const plan = (id: string): FormField[] => [field(`${id}_step`, 'Следующий шаг', 'text', { ...must, hint: 'Например, показать две квартиры' }), field(`${id}_day`, 'Когда', 'date', { ...must, hint: 'В этот день придёт задача' })];
const wishes = (id: string, showWhen: Filter): FormField[] => [field(`${id}_budget`, 'Бюджет до', 'money', { showWhen }), field(`${id}_rooms`, 'Комнат от', 'number', { showWhen }), field(`${id}_area`, 'Где ищет', 'text', { showWhen })];
const address = (id: string, showWhen: Filter): FormField => field(`${id}_home`, 'Адрес объекта⟨недвижимость⟩', 'text', { showWhen, requiredWhen: showWhen, hint: 'Объект появится в базе, остальное впишете после осмотра' });

/** Тексты целиком: собранную из кусков фразу не увидит перевод. */
const SUITS: Record<string, string> = {
  hl_buy: 'Подходит клиенту {{step.hl_who.cl_name}}: {{step.hl_buy_each.ho_name}}, {{step.hl_buy_each.ho_price}}. {{step.hl_buy_each.ho_area}}', hl_rent: 'Подходит клиенту {{step.hl_who.cl_name}}: {{step.hl_rent_each.ho_name}}, {{step.hl_rent_each.ho_price}}. {{step.hl_rent_each.ho_area}}',
  hc_buy: 'Подходит клиенту {{step.hc_who.cl_name}}: {{step.hc_buy_each.ho_name}}, {{step.hc_buy_each.ho_price}}. {{step.hc_buy_each.ho_area}}', hc_rent: 'Подходит клиенту {{step.hc_who.cl_name}}: {{step.hc_rent_each.ho_name}}, {{step.hc_rent_each.ho_price}}. {{step.hc_rent_each.ho_area}}',
  hm_sell: 'Подходящий объект: {{row.ho_name}}, {{row.ho_price}}. Ваших покупателей под эту цену: {{data.hm_sell_count}}, например {{step.hm_sell_each.cl_name}}. Все они в «Кто что ищет»', hm_let: 'Подходящий объект: {{row.ho_name}}, {{row.ho_price}}. Ваших арендаторов под эту цену: {{data.hm_let_count}}, например {{step.hm_let_each.cl_name}}. Все они в «Кто что ищет»',
};
/** Подсказать агенту, что уже есть на продажу или в аренду под этот бюджет. Комнаты и район не отсекают, а только видны в тексте. */
const suits = (id: string, n: string, side: 'buy' | 'rent'): Step => condition(`${id}_${n}`, side === 'buy' ? 'Хочет купить?' : 'Хочет снять?',
  branch(`${id}_${n}_yes`, 'Да', { match: 'all', items: [when(`data.${id}_side`, 'has', side), when(`data.${id}_most`, 'gt', 0)] }, {
    id: `${id}_${n}_each`, kind: 'each', baseId: HOMES, filter: all(when('ho_status', 'eq', 'open'), when('ho_deal', 'eq', side === 'buy' ? 'sell' : 'let'), when('ho_price', 'lte', { ref: `data.${id}_most` })), order: 'ho_price', orderDesc: true, limit: 5, sum: null,
    branches: [branch(`${id}_${n}_one`, 'Каждый объект', null, notify(`${id}_${n}_say`, agentOf(`step.${id}_who.@owner`), SUITS[`${id}_${n}`]))],
  }),
  branch(`${id}_${n}_no`, 'Нет', null));
const offered = (id: string, n: string, side: 'sell' | 'let'): Step => condition(`${id}_${n}`, side === 'sell' ? 'Хочет продать?' : 'Хочет сдать?',
  branch(`${id}_${n}_yes`, 'Да', all(when(`data.${id}_side`, 'has', side)),
    // Собственник звонит второй раз про ту же квартиру: она уже в базе.
    { id: `${id}_${n}_find`, kind: 'record', op: 'find', baseId: HOMES, target: 'filter', set: [], filter: all(when('ho_owner', 'has', { ref: `step.${id}_who.rowId` }), when('ho_name', 'eq', { ref: `data.${id}_home` }), when('ho_deal', 'eq', side)) },
    condition(`${id}_${n}_has`, 'Этот объект уже есть?',
      branch(`${id}_${n}_shut`, 'Да, но он снят или продан', all(when(`step.${id}_${n}_find.ho_status`, 'in', ['done', 'off'])), record(`${id}_${n}_back`, 'update', HOMES, `ref:step.${id}_${n}_find.rowId`, { ho_status: val('prep') })),
      branch(`${id}_${n}_kept`, 'Да', all(when(`step.${id}_${n}_find.rowId`, 'filled'))),
      branch(`${id}_${n}_new`, 'Нет', null, { ...record(`${id}_${n}_home`, 'create', HOMES, 'source', { ho_name: ref(`data.${id}_home`), ho_owner: ref(`step.${id}_who.rowId`), ho_deal: val(side), ho_status: val('prep') }), owner: { kind: 'ref', ref: `step.${id}_who.@owner`, otherwise: starter } }))),
  branch(`${id}_${n}_no`, 'Нет', null));
/** Новый ответ, а если его нет, то, что уже записано: пустым ничего не стираем. */
const fresh = (id: string, key: string) => ({ expr: `если(пусто({data.${id}_${key}}); {step.${id}_who.rb_${key}}; {data.${id}_${key}})` });
/**
 * О чём договорились: кто ищет, тому подбираем, кто продаёт, тому заводим объект. Клиент найден шагом <id>_who, и его могли вести раньше.
 * Прежнее дело закрыто: начинаем заново. Не закрыто: новое добавляем к тому, что есть, а этап «Бронь и сделка» не трогаем.
 */
const agreed = (id: string): Step[] => [
  condition(`${id}_over`, 'Прежнее дело уже закрыто?',
    branch(`${id}_over_yes`, 'Да', all(when(`step.${id}_who.rb_stage`, 'in', ['won', 'lost'])), record(`${id}_open`, 'update', CLIENTS, `ref:step.${id}_who.rowId`, { rb_stage: CLEAR, rb_why: CLEAR, rb_side: ref(`data.${id}_side`), rb_want: ref(`data.${id}_want`) })),
    branch(`${id}_over_no`, 'Нет', null, record(`${id}_plus`, 'update', CLIENTS, `ref:step.${id}_who.rowId`, {
      rb_side: { expr: `текст({step.${id}_who.rb_side}; ", "; {data.${id}_side})` },
      rb_want: { expr: `если(пусто({step.${id}_who.rb_want}) или {step.${id}_who.rb_want} = {data.${id}_want}; {data.${id}_want}; если(пусто({data.${id}_want}); {step.${id}_who.rb_want}; текст({step.${id}_who.rb_want}; ". "; {data.${id}_want})))` },
    }))),
  condition(`${id}_seeks`, 'Ищет жильё?',
    branch(`${id}_seeks_yes`, 'Да', seeks(`data.${id}_side`),
      { id: `${id}_most_step`, kind: 'calc', field: field(`${id}_most`, 'Смотрим объекты до', 'money'), expr: `${fresh(id, 'budget').expr} * ${NEAR}` },
      record(`${id}_look`, 'update', CLIENTS, `ref:step.${id}_who.rowId`, { rb_budget: fresh(id, 'budget'), rb_rooms: fresh(id, 'rooms'), rb_area: fresh(id, 'area') }),
      condition(`${id}_far`, 'Уже ходит на показы или в сделке?', branch(`${id}_far_yes`, 'Да', all(when(`step.${id}_who.rb_stage`, 'in', ['show', 'deal']))), branch(`${id}_far_no`, 'Нет', null, record(`${id}_stage`, 'update', CLIENTS, `ref:step.${id}_who.rowId`, { rb_stage: val('look') }))),
      suits(id, 'buy', 'buy'), suits(id, 'rent', 'rent')),
    branch(`${id}_seeks_no`, 'Нет', null)),
  offered(id, 'sell', 'sell'), offered(id, 'let', 'let'),
];
/** До этой заявки клиента в базе не было. */
const NEW = when('step.hl_find.rowId', 'empty');
const lostSet = (why: Operand) => ({ rb_stage: val('lost'), rb_why: why });
/** Новый клиент или тот же самый. Дальше он всегда step.<id>_who. Карточку того, кто уже есть, здесь не меняют: анкету мог заполнить кто угодно, поэтому сначала разговор, а потом agreed. */
const remember = (id: string, owner: Executor, more: Record<string, Operand> = {}, mail?: string): Step[] => [
  ...(mail ? [onlyMail(id, `data.${id}_phone`, `data.${id}_email`)] : []),
  findClient(`${id}_find`, `data.${id}_phone`, mail),
  condition(`${id}_known`, 'Такой клиент уже есть?',
    branch(`${id}_old`, 'Да', all(when(`step.${id}_find.rowId`, 'filled')), condition(`${id}_kept`, 'Его уже кто-то ведёт?', branch(`${id}_kept_yes`, 'Да', all(when(`step.${id}_find.@owner`, 'filled'))), branch(`${id}_kept_no`, 'Нет', null, { ...record(`${id}_take`, 'update', CLIENTS, `ref:step.${id}_find.rowId`, {}), owner }))),
    branch(`${id}_add`, 'Нет', null, { ...record(`${id}_client`, 'create', CLIENTS, 'source', { cl_name: ref(`data.${id}_name`), cl_phone: ref(`data.${id}_phone`), cl_email: ref(`data.${id}_email`), rb_side: ref(`data.${id}_side`), rb_want: ref(`data.${id}_want`), ...more }), owner })),
  findClient(`${id}_who`, `data.${id}_phone`, mail),
];
/** Кому подходит объект этой цены. Кто бюджета не назвал, тому подошло бы всё подряд, поэтому о таких не сообщаем. */
const fits = (deal: 'sell' | 'let'): Condition[] => [when('rb_side', 'has', deal === 'sell' ? 'buy' : 'rent'), when('rb_stage', 'in', ['new', 'look', 'show']), when('@owner', 'filled'), when('rb_budget', 'gte', { ref: 'data.hm_from' }), when('rb_budget', 'lt', { ref: 'data.hm_to' })];
const commission = (n: string, who: string): Step => ({
  ...record(`hd_${n}`, 'create', PAYMENTS, 'source', { pm_what: { expr: 'текст("Комиссия: "; {data.hd_home.ho_name})' }, pm_client: ref(who), pm_sum: ref('data.hd_fee'), pm_status: ref('data.hd_how'), pm_until: ref('data.hd_due') }), owner: { kind: 'ref', ref: 'step.hd_go.@by', otherwise: starter },
});

const flows = () => ({
  home_lead: process({
    group: null, name: 'Заявка на недвижимость', about: 'Покупатель или собственник оставил заявку: её сразу получает агент, и на звонок есть рабочий час. После разговора покупателю подберут объекты по бюджету, а объект собственника появится в базе.', icon: 'inbox', kind: 'sales',
    def: def({
      start: { kind: 'link' }, title: 'Заявка: {{data.hl_name}}',
      form: [...callMe('hl'), field('hl_side', 'Что вам нужно', 'multi', { ...must, options: sides }), field('hl_budget', 'Бюджет до', 'money', { showWhen: seeks('hl_side') }), field('hl_want', 'Расскажите подробнее', 'long', { hint: 'Что ищете или что продаёте: район, комнаты, сроки' }), ...aboutUs('hl')],
      steps: [
        ...remember('hl', realtor, aboutUsSet('hl') as Record<string, Operand>),
        condition('hl_new', 'Новый клиент ищет жильё?', branch('hl_new_yes', 'Да', { match: 'all', items: [NEW, seeks('data.hl_side')] }, record('hl_first', 'update', CLIENTS, 'ref:step.hl_who.rowId', { rb_stage: val('new'), rb_budget: ref('data.hl_budget') })), branch('hl_new_no', 'Нет', null)),
        ...calling('hl', {
          base: CLIENTS, card: 'ref:step.hl_who.rowId', who: agentOf('step.hl_who.@owner'), action: 'звонит по заявке: {{data.hl_name}}, {{data.hl_phone}}. {{data.hl_side}}. {{data.hl_want}}',
          talk: { label: 'Поговорили', form: [...wishes('hl', seeks('hl_side')), address('hl', offers('hl_side')), ...plan('hl')], set: { rb_step: ref('data.hl_step'), rb_day: ref('data.hl_day') }, steps: agreed('hl') },
          lost: { options: REASONS, silent: 'silent', set: lostSet, only: (silent) => (silent ? all(NEW) : any(NEW, when('step.hl_who.rb_stage', 'in', ['new', 'look', 'show']))) },
        }),
      ],
    }),
  }, bases),
  home_client: process({
    group: null, name: 'Новый клиент', about: 'Позвонили или пришли сами: клиент записан, покупателю сразу подобраны объекты, а объект собственника заведён. Того, кто уже есть в базе, второй раз не будет.', icon: 'user', kind: 'sales',
    def: def({
      title: 'Новый клиент: {{data.hc_name}}',
      form: [field('hc_name', 'Как зовут', 'text', must), field('hc_phone', 'Телефон', 'phone', { requiredWhen: all(when('hc_email', 'empty')) }), field('hc_email', 'Почта', 'email', { requiredWhen: all(when('hc_phone', 'empty')), hint: 'Нужно хотя бы одно: телефон или почта' }), field('hc_side', 'Что нужно', 'multi', { ...must, options: sides }), ...wishes('hc', seeks('hc_side')), address('hc', offers('hc_side')), field('hc_want', 'Что важно', 'long'), ...plan('hc')],
      steps: [
        ...remember('hc', starter, {}, 'hc'),
        record('hc_plan', 'update', CLIENTS, 'ref:step.hc_who.rowId', { rb_step: ref('data.hc_step'), rb_day: ref('data.hc_day') }), ...agreed('hc'),
        condition('hc_his', 'Клиента ведёт другой агент?', branch('hc_his_yes', 'Да', all(when('step.hc_who.@owner', 'filled'), when('step.hc_who.@owner', 'ne', { ref: 'req.starter' })), end('hc_other', 'Этого клиента ведёт другой агент, поэтому дальше работает он', 'ok')), branch('hc_his_no', 'Нет', null)),
      ],
    }),
  }, bases),
  home_next: process({
    group: null, name: 'Следующий шаг с клиентом', about: 'В назначенный день агент получает задачу: связаться и поставить новый шаг. Покупатель, который «думает», не забывается.', icon: 'clock', kind: 'sales',
    def: onDate('hn', {
      base: CLIENTS, field: 'rb_day', shift: { n: 0, unit: 'day', dir: 'before' }, time: '09:00', open: [when('rb_stage', 'ne', 'lost'), when('rb_stage', 'ne', 'won')], title: 'Следующий шаг: {{row.cl_name}}', who: agentOf('row.@owner'), ask: 'связывается с клиентом: {{row.cl_name}}. {{row.rb_step}}', question: ['Чем закончилось', 'Чем закончилось?'],
      next: { id: 'next', label: 'Есть следующий шаг', color: 'gold', day: 'Когда', form: [field('hn_step', 'Следующий шаг', 'text', must)], set: { rb_step: ref('data.hn_step'), rb_day: notToday('data.hn_day') } },
      ends: [
        { id: 'rest', label: 'Пока ничего не нужно', color: 'slate', set: { rb_step: CLEAR, rb_day: CLEAR } },
        { id: 'lost', label: 'Отказался', color: 'red', form: [field('hn_why', 'Почему', 'list', { ...must, options: REASONS })], set: { rb_stage: val('lost'), rb_why: ref('data.hn_why'), rb_step: CLEAR, rb_day: CLEAR } },
      ],
    }),
  }, bases),
  home_match: process({
    group: null, name: 'Кому подойдёт новый объект', about: 'Объект стал «Показываем» или подешевел, и система сама находит в базе покупателей под эту цену. Каждый агент получает одно уведомление обо всех своих. Чуть дороже бюджета тоже подходит: решает агент.', icon: 'search', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: HOMES, on: 'change', filter: { match: 'all', items: [when('ho_status', 'eq', 'open'), when('ho_price', 'filled'), any(when('ho_told', 'empty'), when('ho_price', 'lt', { ref: 'row.ho_told' }))] } }, title: 'Кому подойдёт: {{row.ho_name}}',
      steps: [
        { id: 'hm_from_step', kind: 'calc', field: field('hm_from', 'Бюджет от', 'money'), expr: `округлить({row.ho_price} / ${NEAR}; 0)` },
        // Цену снизили: тех, кому объект подходил и по прежней, второй раз не тревожим.
        { id: 'hm_to_step', kind: 'calc', field: field('hm_to', 'И меньше', 'money'), expr: `если(пусто({row.ho_told}); 1000000000000; округлить({row.ho_told} / ${NEAR}; 0))` },
        record('hm_mark', 'update', HOMES, 'source', { ho_told: ref('row.ho_price') }),
        ...(['sell', 'let'] as const).map((deal): Step => condition(`hm_${deal}`, deal === 'sell' ? 'Продаётся?' : 'Сдаётся?',
          branch(`hm_${deal}_yes`, 'Да', all(when('row.ho_deal', 'eq', deal)), {
            id: `hm_${deal}_each`, kind: 'each', baseId: CLIENTS, order: 'old', limit: 1000, sum: null, filter: all(...fits(deal)),
            // Уведомление одно на агента: его получает самый первый из подходящих клиентов этого агента, а в тексте сказано, сколько их всего.
            branches: [branch(`hm_${deal}_one`, 'Каждый покупатель', null,
              howMany(`hm_${deal}_before`, 'Об этом агенту уже сказали', CLIENTS, all(...fits(deal), when('@owner', 'eq', { ref: `step.hm_${deal}_each.@owner` }), when('@no', 'lt', { ref: `step.hm_${deal}_each.@no` }))),
              condition(`hm_${deal}_first`, 'Агенту уже сказали?', branch(`hm_${deal}_told`, 'Да', all(when(`data.hm_${deal}_before`, 'gt', 0))), branch(`hm_${deal}_tell`, 'Нет', null,
                howMany(`hm_${deal}_count`, 'Сколько его клиентов подходит', CLIENTS, all(...fits(deal), when('@owner', 'eq', { ref: `step.hm_${deal}_each.@owner` }))), notify(`hm_${deal}_say`, agentOf(`step.hm_${deal}_each.@owner`), SUITS[`hm_${deal}`]))))],
          }),
          branch(`hm_${deal}_no`, 'Нет', null))),
      ],
    }),
  }, bases),
  home_show: process({
    group: null, name: 'Назначить показ', about: 'Клиент, объект и время: показ стоит в календаре. На выбор только то, что сейчас показывают, поэтому на проданный объект никого не повезут.', icon: 'calendar', kind: 'sales',
    def: def({
      title: 'Показ: {{data.hs_home}}, {{data.hs_at}}', form: [field('hs_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('hs_home', 'Объект⟨недвижимость⟩', 'link', { ...must, linkBaseId: HOMES, where: all(when('ho_status', 'eq', 'open')) }), field('hs_at', 'Когда', 'datetime', must)],
      steps: [
        { ...record('hs_card', 'create', SHOWINGS, 'source', { sh_name: { expr: 'текст({data.hs_home.ho_name}; ", "; {data.hs_client.cl_name})' }, sh_home: ref('data.hs_home'), sh_client: ref('data.hs_client'), sh_at: ref('data.hs_at'), sh_status: val('wait') }), owner: starter },
        condition('hs_seeks', 'Клиент на этапе поиска?', branch('hs_seeks_yes', 'Да', all(when('data.hs_client.rb_stage', 'in', ['new', 'look'])), record('hs_stage', 'update', CLIENTS, 'ref:data.hs_client', { rb_stage: val('show') })), branch('hs_seeks_no', 'Нет', null)),
        condition('hs_his', 'Объект ведёт другой агент?', branch('hs_his_yes', 'Да', all(when('data.hs_home.@owner', 'filled'), when('data.hs_home.@owner', 'ne', { ref: 'req.starter' })), notify('hs_tell', agentOf('data.hs_home.@owner'), 'Ваш объект покажут {{data.hs_at}}: {{data.hs_home}}. Показывает {{req.starter}}')), branch('hs_his_no', 'Нет', null)),
      ],
    }),
  }, bases),
  home_sure: process({
    group: null, name: 'Подтвердить показ', about: 'За сутки клиент получает сообщение о показе, а если показ назначили позже, то сразу. Писать некуда? Агент получает задачу позвонить. Пустых поездок меньше.', icon: 'bell', kind: 'sales',
    def: def({
      start: { kind: 'date', baseId: SHOWINGS, field: 'sh_at', shift: { n: 1, unit: 'day', dir: 'before' }, time: null, missed: true, filter: all(when('sh_status', 'eq', 'wait'), when('sh_at', 'gt', { ref: 'now' })) }, title: 'Подтвердить показ: {{row.sh_name}}',
      steps: [tell('hq_say', 'row.sh_client', 'Здравствуйте! Ждём вас на показе: {{row.sh_home}}, {{row.sh_at}}. Встречаемся на месте. Если планы изменились, ответьте на это сообщение.',
        task('hq_call', agentOf('row.@owner'), 'подтверждает показ с клиентом: {{row.sh_name}}, {{row.sh_at}}', { n: 3, unit: 'hour', work: true }, [
          field('hq_said', 'Что ответил клиент', 'list', { ...must, options: [choice('yes', 'Придёт', 'green'), choice('move', 'Перенесли', 'blue'), choice('no', 'Отменил', 'red'), choice('none', 'Не дозвонились', 'gold')], hint: 'Перенесли? Поставьте новое время в карточке показа, и о нём тоже напомнят' }),
        ]),
        condition('hq_what', 'Что ответил клиент?',
          branch('hq_yes', 'Придёт', all(when('data.hq_said', 'eq', 'yes')), record('hq_sure', 'update', SHOWINGS, 'source', { sh_status: val('sure') })),
          branch('hq_no', 'Отменил', all(when('data.hq_said', 'eq', 'no')), record('hq_off', 'update', SHOWINGS, 'source', { sh_status: val('cancel') })), branch('hq_rest', 'Остальное', null)))],
    }),
  }, bases),
  home_shown: process({
    group: null, name: 'Как прошёл показ', about: 'Через час после показа агент записывает, что сказал клиент и что делаем дальше. Собственник узнаёт отзыв, а агент объекта видит, что смущает покупателей.', icon: 'clipboard-check', kind: 'sales',
    def: def({
      start: { kind: 'date', baseId: SHOWINGS, field: 'sh_at', shift: { n: 1, unit: 'hour', dir: 'after' }, time: null, missed: true, filter: all(when('sh_status', 'in', ['wait', 'sure'])) }, title: 'Как прошёл показ: {{row.sh_name}}',
      steps: [
        task('hf_mark', agentOf('row.@owner'), 'записывает, как прошёл показ: {{row.sh_name}}', workdays(1), [
          field('hf_said', 'Как прошёл', 'list', { ...must, options: ENDS }),
          field('hf_what', 'Что сказал клиент', 'long', { showWhen: all(when('hf_said', 'eq', 'done')), requiredWhen: all(when('hf_said', 'eq', 'done')) }), field('hf_minus', 'Что смутило', 'multi', { showWhen: all(when('hf_said', 'eq', 'done')), options: DOUBTS }),
          field('hf_tell', 'Что передать собственнику', 'long', { showWhen: all(when('hf_said', 'eq', 'done')), hint: 'Этот текст уйдёт собственнику. Пусто: ничего не передаём' }), ...plan('hf'),
        ], { late: 'lead' }),
        record('hf_save', 'update', SHOWINGS, 'source', { sh_status: ref('data.hf_said'), sh_said: ref('data.hf_what'), sh_minus: ref('data.hf_minus') }),
        condition('hf_known', 'Клиент указан?', branch('hf_has', 'Да', all(when('row.sh_client', 'filled')), record('hf_plan', 'update', CLIENTS, 'ref:row.sh_client', { rb_step: ref('data.hf_step'), rb_day: ref('data.hf_day') })), branch('hf_none', 'Нет', null)),
        condition('hf_news', 'Есть что передать собственнику?',
          branch('hf_news_yes', 'Да', all(when('data.hf_tell', 'filled')), tell('hf_say', 'row.sh_home.ho_owner', 'Здравствуйте! Показали ваш объект: {{row.sh_home}}. {{data.hf_tell}}', task('hf_call', agentOf('row.sh_home.@owner'), 'передаёт собственнику отзыв о показе: {{row.sh_home}}. {{data.hf_tell}}', workdays(1)))),
          branch('hf_news_no', 'Нет', null)),
      ],
    }),
  }, bases),
  home_term: process({
    group: null, name: 'Договор с собственником заканчивается', about: 'За две недели до конца договора агент объекта получает задачу: продлить, обсудить цену или снять с показа. Число показов уже перед глазами.', icon: 'file-text', kind: 'sales',
    def: onDate('ht', {
      base: HOMES, field: 'ho_until', shift: { n: 2, unit: 'week', dir: 'before' }, open: [when('ho_status', 'in', ['prep', 'open', 'hold'])], title: 'Договор заканчивается: {{row.ho_name}}', who: agentOf('row.@owner'), ask: 'продлевает договор с собственником: {{row.ho_name}}, до {{row.ho_until}}. Показов было: {{row.ho_shown}}', due: workdays(5), question: ['Что решили', 'Что решили?'],
      next: { id: 'next', label: 'Продлили', color: 'green', day: 'Договор действует до', form: [field('ht_price', 'Цена', 'money', { ...must, default: ref('row.ho_price') })], set: { ho_price: ref('data.ht_price') } },
      ends: [{ id: 'off', label: 'Не продлили, снимаем', color: 'red', set: { ho_status: val('off') } }],
    }),
  }, bases),
  home_deal: process({
    group: null, name: 'Бронь и сделка', about: 'Объект сразу занят, и второй агент его не забронирует. Бронь кончается: агент продлевает её или снимает. Подписали, и комиссия попадает в «Оплаты» с нужным сроком.', icon: 'handshake', kind: 'sales',
    def: def({
      title: 'Сделка: {{data.hd_home}}',
      form: [
        field('hd_home', 'Объект⟨недвижимость⟩', 'link', { ...must, linkBaseId: HOMES, where: all(when('ho_status', 'eq', 'open')) }), field('hd_client', 'Кто покупает или снимает', 'link', { ...must, linkBaseId: CLIENTS }), field('hd_price', 'О какой цене договорились', 'money', must),
        field('hd_fee', 'Наша комиссия', 'money', { ...must, hint: 'Ноль, если без комиссии' }), field('hd_payer', 'Кто платит комиссию', 'list', { ...must, options: [choice('buyer', 'Покупатель или арендатор', 'blue'), choice('owner', 'Собственник', 'gold')] }), field('hd_until', 'Бронь до', 'date', must),
      ],
      steps: [
        condition('hd_free', 'Объект ещё свободен?', branch('hd_free_yes', 'Да', all(when('data.hd_home.ho_status', 'eq', 'open'))), branch('hd_free_no', 'Нет', null, end('hd_taken', 'Этот объект уже заняли'))),
        record('hd_hold', 'update', HOMES, 'ref:data.hd_home', { ho_status: val('hold'), ho_hold: ref('data.hd_until') }),
        condition('hd_seeks', 'Клиент ищет жильё?', branch('hd_seeks_yes', 'Да', all(when('data.hd_client.rb_stage', 'filled')), record('hd_stage', 'update', CLIENTS, 'ref:data.hd_client', { rb_stage: val('deal'), rb_step: CLEAR, rb_day: CLEAR })), branch('hd_seeks_no', 'Нет', null)),
        {
          ...task('hd_go', starter, 'ведёт сделку до подписания: {{data.hd_home}}, бронь до {{data.hd_until}}', workdays(1), [
            field('hd_said', 'Чем закончилось', 'list', { ...must, options: [choice('sign', 'Подписали', 'green'), choice('more', 'Продлить бронь', 'gold'), choice('off', 'Сорвалась', 'red')] }),
            field('hd_more', 'Бронь теперь до', 'date', { showWhen: all(when('hd_said', 'eq', 'more')), requiredWhen: all(when('hd_said', 'eq', 'more')) }),
            field('hd_why', 'Почему сорвалась', 'text', { showWhen: all(when('hd_said', 'eq', 'off')), requiredWhen: all(when('hd_said', 'eq', 'off')) }),
            field('hd_how', 'Комиссия', 'list', { showWhen: all(when('hd_said', 'eq', 'sign')), requiredWhen: all(when('hd_said', 'eq', 'sign')), options: [choice('paid', 'Оплачено', 'green'), choice('wait', 'Ждём', 'gold')] }),
            field('hd_due', 'Заплатят до', 'date', { showWhen: all(when('hd_said', 'eq', 'sign'), when('hd_how', 'eq', 'wait')), requiredWhen: all(when('hd_said', 'eq', 'sign'), when('hd_how', 'eq', 'wait')) }),
          ], { late: 'lead' }), due: { ref: 'data.hd_until' },
        } as Step,
        condition('hd_what', 'Чем закончилось?',
          branch('hd_longer', 'Продлить бронь', all(when('data.hd_said', 'eq', 'more')), { id: 'hd_until_step', kind: 'calc', field: field('hd_until', 'Бронь до', 'date'), expr: '{data.hd_more}' }, record('hd_move', 'update', HOMES, 'ref:data.hd_home', { ho_hold: ref('data.hd_more') }), back('hd_wait', 'hd_go')),
          branch('hd_broke', 'Сорвалась', all(when('data.hd_said', 'eq', 'off')),
            record('hd_open', 'update', HOMES, 'ref:data.hd_home', { ho_status: val('open'), ho_hold: CLEAR }),
            condition('hd_again', 'Клиент ищет жильё?', branch('hd_again_yes', 'Да', all(when('data.hd_client.rb_stage', 'filled')), record('hd_back', 'update', CLIENTS, 'ref:data.hd_client', { rb_stage: val('look'), rb_step: val('Подобрать другой вариант'), rb_day: { expr: 'плюсдней(сегодня(); 1)' } })), branch('hd_again_no', 'Нет', null)),
            notify('hd_boss', role('owner'), 'Сделка сорвалась: {{data.hd_home}}. {{data.hd_why}}'), end('hd_end', 'Сделка сорвалась')),
          branch('hd_signed', 'Подписали', null)),
        record('hd_done', 'update', HOMES, 'ref:data.hd_home', { ho_status: val('done'), ho_price: ref('data.hd_price'), ho_hold: CLEAR }),
        condition('hd_glad', 'Клиент искал жильё?', branch('hd_glad_yes', 'Да', all(when('data.hd_client.rb_stage', 'filled')), record('hd_won', 'update', CLIENTS, 'ref:data.hd_client', { rb_stage: val('won') })), branch('hd_glad_no', 'Нет', null)),
        condition('hd_pays', 'Кто платит комиссию?', branch('hd_pays_none', 'Без комиссии', all(when('data.hd_fee', 'lte', 0))), branch('hd_pays_owner', 'Собственник', all(when('data.hd_payer', 'eq', 'owner')), commission('fee1', 'data.hd_home.ho_owner')), branch('hd_pays_buyer', 'Покупатель или арендатор', null, commission('fee2', 'data.hd_client'))),
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes({ asks: mineOr('realtor') }), bases, 'payment_in', 'payment_late', 'payment_some', 'payment_fix'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', f: string | null, columns: string[], ...filter: Condition[]): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: f, columns, filter: only(...filter) });
const paid = (kind: 'month' | 'year') => ({ period: period(kind, 'pm_paid'), filter: only(is('pm_status', 'eq', 'paid')) });

export const realty: Builtin = {
  id: 'realty', icon: 'building-2', name: 'Агентство недвижимости',
  about: 'Объекты, покупатели, показы и комиссия в одном месте. Новый объект сам находит своих покупателей, отзыв после показа доходит до собственника, бронь не достаётся двоим, а договор с собственником не заканчивается незаметно.',
  group: 'realty', words: 'риелтор риэлтор недвижимость квартиры новостройки участки показы брокер застройщик ипотека дома коммерческая', fits: ['Риелтор, который работает один', 'Коммерческая недвижимость', 'Участки и загородные дома', 'Отдел продаж застройщика', 'Подбор жилья в аренду за комиссию'],
  lacks: 'На сайты объявлений отсюда ничего не выгружается, чужие объявления не загружаются, собственника и документы по реестрам система не проверяет. Процент агентам сам не начисляется: правило вы включаете в разделе «Мотивация». Свою квартиру сдаёте сами? Для этого есть «Сдача в аренду».', later: ['mail', 'telegram', 'site'],
  parts() {
    const v = views({
      reports: [
        { name: 'Что смущает покупателей', about: 'Что говорили на показах за последние 90 дней: цена, состояние или документы', roles: ['realtor', 'owner'], config: report('base', SHOWINGS, { view: 'shares', period: period('days90', 'sh_at'), filter: only(is('sh_status', 'eq', 'done')), groups: [by('sh_minus')], measures: [count('n', 'Показов')] }) },
        { name: 'Показы по агентам', about: 'Сколько показов провёл каждый за месяц и сколько сорвалось', roles: ['owner'], config: report('base', SHOWINGS, { view: 'rating', compare: 'prev', period: period('month', 'sh_at'), groups: [by('sh_who')], measures: [count('done', 'Прошли', only(is('sh_status', 'eq', 'done'))), count('off', 'Не состоялись', only(is('sh_status', 'in', ['missed', 'cancel'])), 'down')] }) },
        { name: 'Комиссия по агентам', about: 'Сколько комиссии каждый принёс за год и сколько ещё ждём', roles: ['owner'], config: report('base', PAYMENTS, { view: 'table', period: period('year'), groups: [by('@owner')], measures: [calc('got', 'Получено', 'sum', 'pm_sum', only(is('pm_status', 'eq', 'paid'))), calc('wait', 'Ждём', 'sum', 'pm_sum', only(is('pm_status', 'in', ['wait', 'late'])))] }) },
        { name: 'Откуда приходят покупатели', about: 'Какой источник приводит покупателей и сколько из них дошло до сделки, за год', roles: ['owner'], config: report('base', CLIENTS, { view: 'table', period: period('year'), filter: only(is('rb_stage', 'filled')), groups: [by('cl_from')], measures: [count('n', 'Обратились'), count('won', 'Купили или сняли', only(is('rb_stage', 'eq', 'won')))] }) },
        ...seen(['owner'], 'paid', 'debts'),
      ],
      sections: [
        {
          name: 'Мои показы и клиенты', icon: 'calendar', roles: ['realtor'],
          blocks: [
            tasks, { id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ['processes.home_client', 'processes.home_show', 'processes.home_deal'] },
            weekly(rows('days', 'Показы', SHOWINGS, 'calendar', 'sh_at', ['sh_name', 'sh_status'], is('sh_status', 'ne', 'cancel'))),
            rows('board', 'Кто что ищет', CLIENTS, 'board', 'rb_stage', ['cl_name', 'rb_budget', 'rb_rooms', 'rb_step', 'rb_day'], is('rb_stage', 'in', ['new', 'look', 'show', 'deal'])),
            rows('homes', 'Сейчас показываем', HOMES, 'table', null, ['ho_name', 'ho_deal', 'ho_price', 'ho_rooms', 'ho_area', 'ho_who'], is('ho_status', 'eq', 'open')),
          ],
        },
        {
          name: 'Агентство сегодня', icon: 'building-2', roles: ['owner'],
          blocks: [
            tasks, show('got', 'half', 'Комиссия за месяц', report('base', PAYMENTS, { view: 'number', compare: 'prev', ...paid('month'), measures: [calc('sum', 'Получено', 'sum', 'pm_sum')] })),
            show('fresh', 'third', 'Новые клиенты без ответа', report('base', CLIENTS, { view: 'number', period: period('all'), filter: only(is('rb_stage', 'eq', 'new')), measures: [count('n', 'Клиентов', undefined, 'down')] })),
            show('shown', 'third', 'Показов за неделю', report('base', SHOWINGS, { view: 'number', compare: 'prev', period: period('week', 'sh_at'), filter: only(is('sh_status', 'eq', 'done')), measures: [count('n', 'Показов')] })),
            show('wait', 'third', 'Ждём комиссии', report('base', PAYMENTS, { view: 'number', period: period('all'), filter: only(is('pm_status', 'in', ['wait', 'late'])), measures: [calc('sum', 'Ждём', 'sum', 'pm_sum')] })),
            rows('board', 'Объекты по статусам', HOMES, 'board', 'ho_status', ['ho_name', 'ho_price', 'ho_who', 'ho_shown'], is('ho_status', 'in', ['prep', 'open', 'hold'])),
            rows('still', 'Показываем, но показов не было', HOMES, 'table', null, ['ho_name', 'ho_price', 'ho_who', 'ho_until'], is('ho_status', 'eq', 'open'), is('ho_shown', 'eq', 0)),
            rows('terms', 'Договоры, которые скоро закончатся', HOMES, 'table', null, ['ho_name', 'ho_until', 'ho_who', 'ho_shown'], is('ho_status', 'in', ['prep', 'open', 'hold']), is('ho_until', 'soon', 14)),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('sales', 'payments'),
      roles: { realtor: { name: 'Риелтор', color: 'teal', about: 'Ведёт своих покупателей и собственников, проводит показы и сделки', hireable: true }, ...roles('owner') },
      bases: {
        ...CORE.bases, clients: clientBase(people, 'Покупатели и собственники: кто что ищет или продаёт'),
        homes: { ...base('Объекты недвижимости', 'house', 'Что продаём и сдаём, по какой цене и до какого числа договор', homes), views: { po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: 'ho_status' } }, dogovory: { name: 'Договоры', type: 'calendar', config: { sort: [], columns: [], dateField: 'ho_until' } } } },
        showings: { ...base('Показы', 'calendar', 'Кому, что и когда показываем и что сказал клиент', showings), views: { kalendar: { name: 'Календарь', type: 'calendar', config: { sort: [], columns: [], dateField: 'sh_at', calendar: 'week' } } } },
        payments: paymentBase(bases.payments),
      },
      inbox: INBOX, processes: flows(),
      rights: {
        // Объекты видят все агенты: иначе нечего предлагать. Телефоны чужих клиентов и собственников закрыты вместе с самими клиентами.
        realtor: { ...v.rights('realtor'), inbox: 'own', bases: { clients: own, homes: { ...look, create: true, edit: 'own' }, showings: own, payments: own }, kinds: { sales: run('own'), payments: run('own') } },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve', 'reports'],
          bases: { clients: keep, homes: keep, showings: keep, payments: keep, staff: look }, kinds: { sales: lead, payments: lead },
        },
      },
    };
  },
};
