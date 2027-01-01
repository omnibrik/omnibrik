// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { FieldDef } from '@crm/shared/fields';
import type { Due, Executor, FormField, Ref, Step } from '@crm/shared/process';
import { all, back, branch, choice, CLEAR, condition, end, field, must, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { clientBase, CLIENTS, clients, def, kinds, roles } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book, type Recipe } from './book.ts';
import { onDate, withClient } from './steps.ts';

export const LEADS = 'bases.leads';
export const leads: FieldDef[] = [
  field('ld_name', 'Имя', 'text', must), field('ld_phone', 'Телефон', 'phone'), field('ld_email', 'Почта', 'email'), field('ld_want', 'Что нужно', 'long'),
  field('ld_status', 'Статус', 'list', { initial: { value: 'new' }, options: [choice('new', 'Новая', 'slate'), choice('talk', 'Договариваемся', 'gold'), choice('won', 'Стал клиентом', 'green'), choice('lost', 'Отказ', 'red')] }),
  field('ld_who', 'Кто ведёт', 'user', { owner: true }), field('ld_again', 'Когда связаться', 'date'), field('ld_why', 'Почему отказался', 'text'),
];
export const leadBase = (list: FieldDef[] = leads) => ({ ...base('Заявки', 'inbox', 'Кто обратился и чем закончилось', list), views: { po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: 'ld_status' } } } });
const fields = { clients: clients(), leads };
const status = (id: string, value: string, more = {}) => record(id, 'update', LEADS, 'step:ln_card', { ld_status: val(value), ...more });

export interface SalesOptions {
  /** Роль, которая отвечает на заявки. */
  asks?: string;
  /** За сколько ответить. Обычно час рабочего времени: заявка, которая пришла ночью, утром ещё не просрочена. */
  reply?: Due;
  /** Свои вопросы в форме и куда записать ответ в «Заявках»: { form: [field('ln_area', 'Площадь', 'number')], set: { rp_area: 'ln_area' } }. Ключи начинаются с ln_, а поля базы добавляют в leadBase([...leads, …]). */
  ask?: { form: FormField[]; set: Record<string, string> };
  /** Спросить, можно ли писать потом: нужно поле client.agree. */
  agree?: boolean;
  /** Что сделать, когда договорились и клиент уже в базе: завести заказ, сделку, объект. Вызывается для каждой ветки, поэтому к своим id шагов добавляйте n. */
  won?: (lead: { client: Ref; name: Ref; want: Ref; n: 1 | 2 }) => Step[];
}
export const salesRecipes = ({ asks = 'manager', reply = { n: 1, unit: 'hour', work: true }, ask, agree, won }: SalesOptions = {}): Record<string, Recipe> => {
  const then = (name: Ref, want: Ref) => (client: Ref, n: 1 | 2) => won?.({ client, name, want, n }) ?? [];
  /** Кому досталась заявка, тот с ней и связывается. */
  const his: Executor = { kind: 'ref', ref: 'step.ln_card.@owner', otherwise: { kind: 'role', roleId: `roles.${asks}`, team: 'any' } };
  return {
  lead_new: {
    name: 'Заявка с сайта', about: 'Человек оставил заявку по ссылке, и она не потеряется: у неё сразу есть ответственный и срок ответа. Не дозвонились? Попробуют завтра. Просили позже? Система напомнит в нужный день.', icon: 'inbox', kind: 'sales', words: 'лид лиды форма обращение новый клиент перезвонить заказать звонок',
    asks: { reply: { name: 'Сколько рабочих часов на ответ', at: 'ln_call.due.n', min: 1, max: 80 } },
    def: def({
      start: { kind: 'link' }, title: 'Заявка: {{data.ln_name}}',
      form: [field('ln_name', 'Как вас зовут', 'text', must), field('ln_phone', 'Телефон', 'phone', must), field('ln_email', 'Почта', 'email'), field('ln_want', 'Что вам нужно', 'long'), ...(ask?.form ?? []), ...(agree ? [field('ln_agree', 'Можно присылать новости и предложения', 'bool')] : [])],
      steps: [
        { ...record('ln_card', 'create', LEADS, 'source', { ld_name: ref('data.ln_name'), ld_phone: ref('data.ln_phone'), ld_email: ref('data.ln_email'), ld_want: ref('data.ln_want'), ld_status: val('new'), ...Object.fromEntries(Object.entries(ask?.set ?? {}).map(([k, id]) => [k, ref(`data.${id}`)])) }), owner: role(asks) },
        task('ln_call', his, 'связывается с человеком: {{data.ln_name}}, {{data.ln_phone}}', reply, [
          field('ln_said', 'Чем закончилось', 'list', { ...must, options: [choice('won', 'Договорились', 'green'), choice('none', 'Не дозвонились', 'slate'), choice('later', 'Связаться позже', 'gold'), choice('no', 'Отказ', 'red')] }),
          field('ln_day', 'Когда связаться', 'date', { showWhen: all(when('ln_said', 'eq', 'later')), requiredWhen: all(when('ln_said', 'eq', 'later')) }),
          field('ln_why', 'Почему отказ', 'text', { showWhen: all(when('ln_said', 'eq', 'no')) }),
        ], { late: 'lead' }),
        condition('ln_what', 'Чем закончилось?',
          branch('ln_won', 'Договорились', all(when('data.ln_said', 'eq', 'won')),
            // Человек мог обратиться не в первый раз: второй такой же клиент не нужен, а телефон в базе может быть без повторов.
            ...withClient('ln', { name: 'data.ln_name', phone: 'data.ln_phone', email: 'data.ln_email', note: 'data.ln_want', ...(agree ? { more: { cl_agree: ref('data.ln_agree') } } : {}) },
              // Клиент уже был, а разрешил писать только сейчас.
              (client, n) => [...(agree && n === 1 ? [record('ln_keep', 'update', CLIENTS, 'step:ln_find', { cl_agree: { expr: 'если({data.ln_agree}; {data.ln_agree}; {step.ln_find.cl_agree})' } })] : []), ...then('data.ln_name', 'data.ln_want')(client, n)]), status('ln_done', 'won')),
          branch('ln_none', 'Не дозвонились', all(when('data.ln_said', 'eq', 'none')), { id: 'ln_rest', kind: 'wait', mode: 'time', due: workdays(1), until: null, filter: all() }, back('ln_retry', 'ln_call')),
          branch('ln_later', 'Связаться позже', all(when('data.ln_said', 'eq', 'later')),
            status('ln_talk', 'talk', { ld_again: ref('data.ln_day') }), { id: 'ln_wait', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.ln_day', filter: all() }, status('ln_now', 'talk', { ld_again: CLEAR }), back('ln_back', 'ln_call')),
          branch('ln_no', 'Отказ', null, status('ln_lost', 'lost', { ld_why: ref('data.ln_why') }), end('ln_end', 'Отказ'))),
      ],
    }),
  },
  lead_stuck: {
    name: 'Напомнить о зависшей заявке', about: 'День связаться прошёл, а заявка всё ещё открыта: тот, кто её ведёт, пишет, что происходит, и ставит новый день или закрывает. Ни одна не забудется.', icon: 'clock', kind: 'sales', words: 'сделка зависла застряла забыли следующий шаг просрочен воронка перезвонить',
    def: onDate('lk', {
      base: LEADS, field: 'ld_again', shift: { n: 1, unit: 'day', dir: 'after' }, open: [when('ld_status', 'in', ['new', 'talk'])], title: 'Зависла заявка: {{row.ld_name}}',
      who: { kind: 'ref', ref: 'row.@owner', otherwise: { kind: 'role', roleId: `roles.${asks}`, team: 'any' } }, ask: 'решает, что с заявкой: {{row.ld_name}}. {{row.ld_want}}', question: ['Что с заявкой', 'Что с заявкой?'],
      next: { id: 'talk', label: 'Ещё договариваемся', color: 'gold', day: 'Когда связаться снова', set: { ld_status: val('talk') } },
      ends: [
        { id: 'won', label: 'Стал клиентом', color: 'green', steps: withClient('lk', { name: 'row.ld_name', phone: 'row.ld_phone', email: 'row.ld_email', note: 'row.ld_want' }, then('row.ld_name', 'row.ld_want')), set: { ld_status: val('won'), ld_again: CLEAR } },
        { id: 'lost', label: 'Отказ', color: 'red', form: [field('lk_why', 'Почему отказ', 'text')], set: { ld_status: val('lost'), ld_why: ref('data.lk_why'), ld_again: CLEAR } },
      ],
    }),
  },
  };
};
export const sales = book('sales', () => salesRecipes(), fields, () => ({ kinds: kinds('sales'), roles: roles('manager'), bases: { clients: clientBase(fields.clients), leads: leadBase() } }));
