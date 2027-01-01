// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Воронка: обращение, у которого всегда есть ответственный и следующий шаг. Одни и те же куски у сделки, поездки, полиса и покупателя квартиры.
import type { Condition, FieldDef, Filter, ListOption } from '@crm/shared/fields';
import type { Due, Executor, FormField, Operand, Step } from '@crm/shared/process';
import { all, back, branch, choice, CLEAR, condition, end, field, must, record, ref, starter, task, val, when } from '../../../seed/processes.ts';
import { client, CLIENTS } from '../templates/common.ts';
import { base } from '../templates/kit.ts';
import { sameMail, withClient } from './steps.ts';

type Values = Record<string, Operand | typeof CLEAR>;

// ——— Обращение ———

/** Карточка обращения: сделка, поездка, полис. */
export interface Card {
  base: string;
  /** Поле карточки, где выбран клиент. */
  client: string;
  /** Чем заполнить новую карточку. */
  set: Values;
  /** Роль, которая ведёт обращения. */
  asks: string;
}
/** Звонок по заявке: договорились о следующем шаге, не дозвонились или отказ. */
export interface Calling {
  base: string;
  /** Какую строку этой базы менять: step:<шаг>. */
  card: string;
  who: Executor;
  /** За сколько ответить. Обычно час рабочего времени: ночная заявка утром ещё не просрочена. */
  reply?: Due;
  /** Что делает тот, кому досталась заявка. */
  action: string;
  /** Договорились: что спросить, куда записать и что сделать потом. */
  talk: { label: string; form: FormField[]; set: Values; steps?: Step[] };
  /** Отказ. silent: причина, когда так и не дозвонились. only: записать отказ в карточку, только если верно. silent: просто не дозвонились, а не услышали отказ. Того, с кем уже работают, чужая заявка отказом не сделает. */
  lost: { options: ListOption[]; silent: string; set: (why: Operand) => Values; only?: (silent: boolean) => Filter };
}
export interface Inquiry extends Card, Pick<Calling, 'reply' | 'action' | 'talk' | 'lost'> {
  /** Что ещё записать о новом клиенте: откуда узнал, согласен ли на сообщения. */
  person?: Values;
}
/** Как зовут и куда звонить: так заполняет форму по ссылке сам клиент. */
export const callMe = (id: string): FormField[] => [field(`${id}_name`, 'Как вас зовут', 'text', must), field(`${id}_phone`, 'Телефон', 'phone', must), field(`${id}_email`, 'Почта', 'email')];
/** Откуда узнали и можно ли писать: одинаково во всех анкетах. */
export const aboutUs = (id: string): FormField[] => [field(`${id}_from`, 'Откуда узнали о нас', 'list', { options: client.from.options }), field(`${id}_agree`, 'Можно присылать новости и предложения', 'bool')];
export const aboutUsSet = (id: string): Values => ({ cl_from: ref(`data.${id}_from`), cl_agree: ref(`data.${id}_agree`) });

/** Поле нужно только для одного ответа. */
const onlyFor = (rule: Condition, list: FormField[]): FormField[] =>
  list.map(({ required, showWhen, requiredWhen, ...f }) => ({ ...f, showWhen: both(rule, showWhen), ...(required || requiredWhen ? { requiredWhen: both(rule, requiredWhen ?? showWhen) } : {}) }));
const both = (rule: Condition, more?: Filter): Filter => ({ match: 'all', items: [rule, ...(more ? [more] : [])] });
export const byRole = (key: string): Executor & { kind: 'role' } => ({ kind: 'role', roleId: `roles.${key}`, team: 'any' });

/** Звонят, пока не дозвонятся: три попытки, между ними полдня. Дальше отказ с причиной, поэтому брошенных заявок не остаётся. */
export function calling(id: string, o: Calling): Step[] {
  const said = (x: string) => when(`data.${id}_said`, 'eq', x);
  const lose = (step: string, why: Operand, silent: boolean): Step => {
    const save = record(step, 'update', o.base, o.card, o.lost.set(why));
    return o.lost.only ? condition(`${step}_if`, 'Записать отказ в карточку?', branch(`${step}_if_yes`, 'Да', o.lost.only(silent), save), branch(`${step}_if_no`, 'Нет', null)) : save;
  };
  return [
    task(`${id}_call`, o.who, o.action, o.reply ?? { n: 1, unit: 'hour', work: true }, [
      field(`${id}_said`, 'Чем закончилось', 'list', { ...must, options: [choice('talk', o.talk.label, 'green'), choice('none', 'Не дозвонились', 'gold'), choice('no', 'Отказ', 'red')] }),
      ...onlyFor(when(`${id}_said`, 'eq', 'talk'), o.talk.form),
      ...onlyFor(when(`${id}_said`, 'eq', 'no'), [field(`${id}_why`, 'Почему отказ', 'list', { ...must, options: o.lost.options })]),
    ], { late: 'lead' }),
    condition(`${id}_what`, 'Чем закончилось?',
      branch(`${id}_talk`, o.talk.label, all(said('talk')), record(`${id}_next`, 'update', o.base, o.card, o.talk.set), ...(o.talk.steps ?? [])),
      branch(`${id}_none`, 'Не дозвонились', all(said('none')),
        { id: `${id}_try_step`, kind: 'calc', field: field(`${id}_try`, 'Сколько раз звонили', 'number'), expr: `{data.${id}_try} + 1` },
        condition(`${id}_enough`, 'Звонили уже три раза?',
          branch(`${id}_stop`, 'Да', all(when(`data.${id}_try`, 'gte', 3)), lose(`${id}_silent`, val(o.lost.silent), true), end(`${id}_quiet`, 'Не дозвонились за три раза')),
          branch(`${id}_more`, 'Нет', null, { id: `${id}_rest`, kind: 'wait', mode: 'time', due: { n: 4, unit: 'hour', work: true }, until: null, filter: all() }, back(`${id}_retry`, `${id}_call`)))),
      branch(`${id}_no`, 'Отказ', null, lose(`${id}_lost`, ref(`data.${id}_why`), false), end(`${id}_end`, 'Отказ'))),
  ];
}
/** Поиск клиента по телефону из формы. mail: id, под которым шаг onlyMail сосчитал почту, если телефона могло и не быть. */
export const findClient = (step: string, phone: string, mail?: string): Step => ({
  id: step, kind: 'record', op: 'find', baseId: CLIENTS, target: 'filter', set: [], filter: mail ? { match: 'any', items: [all(when('cl_phone', 'filled'), when('cl_phone', 'eq', { ref: phone })), sameMail(mail)] } : all(when('cl_phone', 'eq', { ref: phone })),
});
/** Заявка от клиента: карточка заведена и отдана тому, кто этого клиента уже ведёт, а нового берёт следующий по очереди. Дальше calling. В форме запуска нужны callMe(id). */
export function inquiry(id: string, o: Inquiry): Step[] {
  const data = (x: string) => ref(`data.${id}_${x}`);
  const card = `step:${id}_card`;
  const his = (from: string): Executor => ({ kind: 'ref', ref: `step.${id}_${from}.@owner`, otherwise: byRole(o.asks) });
  return [
    findClient(`${id}_find`, `data.${id}_phone`),
    { ...record(`${id}_card`, 'create', o.base, 'source', { [o.client]: ref(`step.${id}_find.rowId`), ...o.set }), owner: his('find') },
    condition(`${id}_known`, 'Клиент с таким телефоном уже есть?',
      branch(`${id}_old`, 'Да', all(when(`step.${id}_find.rowId`, 'filled')),
        // Того, кто вёл клиента раньше, могли уже уволить.
        condition(`${id}_kept`, 'Есть кому его вести?', branch(`${id}_kept_yes`, 'Да', all(when(`step.${id}_card.@owner`, 'filled'))), branch(`${id}_kept_no`, 'Нет', null,
          // Вместе с карточкой отдаём и самого клиента: иначе тот, кто звонит, не откроет его телефон.
          { ...record(`${id}_give`, 'update', o.base, card, {}), owner: byRole(o.asks) }, { ...record(`${id}_take`, 'update', CLIENTS, `ref:step.${id}_find.rowId`, {}), owner: his('card') }))),
      branch(`${id}_add`, 'Нет', null,
        { ...record(`${id}_client`, 'create', CLIENTS, 'source', { cl_name: data('name'), cl_phone: data('phone'), cl_email: data('email'), ...o.person }), owner: his('card') },
        record(`${id}_link`, 'update', o.base, card, { [o.client]: ref(`step.${id}_client.rowId`) }))),
    ...calling(id, { ...o, card, who: his('card') }),
  ];
}

/** Клиент из базы или новый: одинаковое начало формы у всех кнопок «Новая сделка», «Новая поездка». Написал в соцсети и телефона не дал? Хватит почты. Дальше withClient с byMail. */
export const whoIs = (id: string): FormField[] => {
  const fresh = all(when(`${id}_client`, 'empty'));
  const no = (x: string): Filter => all(when(`${id}_client`, 'empty'), when(`${id}_${x}`, 'empty'));
  return [
    field(`${id}_client`, 'Клиент', 'link', { linkBaseId: CLIENTS, hint: 'Обратился впервые? Оставьте пустым и впишите имя' }),
    field(`${id}_name`, 'Как зовут', 'text', { showWhen: fresh, requiredWhen: fresh }), field(`${id}_phone`, 'Телефон', 'phone', { showWhen: fresh, requiredWhen: no('email') }),
    field(`${id}_email`, 'Почта', 'email', { showWhen: fresh, requiredWhen: no('phone'), hint: 'Нужно хотя бы одно: телефон или почта' }),
  ];
};
/** Новый клиент из whoIs для withClient. */
export const newOne = (id: string) => ({ name: `data.${id}_name`, phone: `data.${id}_phone`, email: `data.${id}_email`, byMail: true } as const);
/** Позвонили или пришли сами: карточку заводит сотрудник. Чужого клиента он себе не заберёт: карточка достаётся тому, кто этого клиента ведёт. */
export function byHand(id: string, o: Omit<Card, 'asks'> & { person?: Values; steps?: (n: 1 | 2 | 3) => Step[] }): Step[] {
  const card = (row: string, n: 1 | 2 | 3): Step[] => [
    { ...record(`${id}_card${n}`, 'create', o.base, 'source', { [o.client]: ref(row), ...o.set }), owner: n === 2 ? starter : { kind: 'ref', ref: n === 1 ? `step.${id}_find.@owner` : `data.${id}_client.@owner`, otherwise: starter } },
    ...(o.steps?.(n) ?? []),
    ...(n === 2 ? [] : [condition(`${id}_his${n}`, 'Клиента ведёт другой сотрудник?',
      branch(`${id}_his${n}_yes`, 'Да', all(when(`step.${id}_card${n}.@owner`, 'filled'), when(`step.${id}_card${n}.@owner`, 'ne', { ref: 'req.starter' })), end(`${id}_tell${n}`, 'Этого клиента ведёт другой сотрудник, поэтому карточка у него', 'ok')), branch(`${id}_his${n}_no`, 'Нет', null))]),
  ];
  return [condition(`${id}_who`, 'Клиент уже выбран?',
    branch(`${id}_chosen`, 'Да', all(when(`data.${id}_client`, 'filled')), ...card(`data.${id}_client`, 3)),
    branch(`${id}_new`, 'Нет', null, ...withClient(id, newOne(id), (row, n) => card(row, n))))];
}

// ——— Сделки ———

export const DEALS = 'bases.deals';
/** Сделка ещё не решена. */
export const openDeal: Condition = when('de_stage', 'in', ['new', 'talk', 'offer']);
/** Пока сделку не решили. Дальше шага нет, и поля о нём прячутся. */
const alive = all(openDeal);
const lost = all(when('de_stage', 'eq', 'lost'));
const won = all(when('de_stage', 'eq', 'won'));
export const deal = {
  name: field('de_name', 'Сделка', 'text', { ...must, hint: 'Что и кому продаём' }),
  client: field('de_client', 'Клиент', 'link', { linkBaseId: CLIENTS }),
  stage: field('de_stage', 'Этап', 'list', {
    initial: { value: 'new' }, options: [choice('new', 'Новая', 'slate'), choice('talk', 'Договариваемся', 'gold'), choice('offer', 'Предложение у клиента', 'blue'), choice('won', 'Выиграна', 'green'), choice('lost', 'Проиграна', 'red')],
  }),
  sum: field('de_sum', 'Сумма', 'money'),
  need: field('de_need', 'Что нужно клиенту', 'long'),
  step: field('de_step', 'Следующий шаг', 'text', { showWhen: alive, hint: 'Например, позвонить или отправить договор' }),
  day: field('de_day', 'Когда следующий шаг', 'date', { showWhen: alive, requiredWhen: all(when('de_stage', 'in', ['talk', 'offer'])), hint: 'В этот день придёт задача' }),
  why: field('de_why', 'Почему проиграли', 'list', {
    showWhen: lost, requiredWhen: lost,
    options: [choice('price', 'Дорого', 'gold'), choice('other', 'Выбрали других', 'red'), choice('silent', 'Не дозвонились', 'slate'), choice('mind', 'Передумали', 'violet'), choice('wrong', 'Не наш клиент', 'teal'), choice('slow', 'Мы долго отвечали', 'pink')],
  }),
  who: field('de_who', 'Менеджер сделки', 'user', { owner: true, initial: { ref: 'me' } }),
  closed: field('de_closed', 'Когда решилось', 'date', { hint: 'Ставит процесс, когда сделку выиграли или проиграли' }),
  /** По выбору: предложение и работа после продажи. */
  offer: field('de_offer', 'Что предложили', 'long'),
  till: field('de_till', 'Цена действует до', 'date'),
  until: field('de_until', 'Сделать до', 'date', { showWhen: won }),
  doer: field('de_doer', 'Кто делает', 'user', { showWhen: won }),
  work: field('de_work', 'Работа', 'list', { showWhen: won, options: [choice('wait', 'Передаём', 'slate'), choice('doing', 'Делают', 'gold'), choice('ready', 'Готово', 'green')] }),
  gave: field('de_gave', 'Вернули клиенту', 'money', { showWhen: lost, hint: 'Ставит процесс «Сделку проиграли», если после победы клиент передумал' }),
  /** Для базы «Оплаты»: за какую сделку платят. */
  of: field('de_of', 'Сделка', 'link', { linkBaseId: 'bases.deals' }),
  from: field('de_from', 'Откуда клиент', 'lookup', { via: 'de_client', of: 'cl_from', partial: true }),
};
export const deals = (...more: FieldDef[]): FieldDef[] => [deal.name, deal.client, deal.stage, deal.sum, deal.step, deal.day, deal.need, deal.why, deal.who, ...more, deal.closed];
export const dealBase = (list: FieldDef[] = deals()) => ({
  ...base('Сделки', 'handshake', 'Кому и что продаём, на каком этапе и что делать дальше', list),
  views: { po_etapam: { name: 'По этапам', type: 'board', config: { sort: [], columns: [], boardField: 'de_stage' } }, shagi: { name: 'Следующие шаги', type: 'calendar', config: { sort: [], columns: [], dateField: 'de_day', filter: alive } } },
});
