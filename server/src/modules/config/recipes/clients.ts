// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor } from '@crm/shared/process';
import { all, branch, choice, condition, end, field, must, notify, record, ref, task, when, workdays } from '../../../seed/processes.ts';
import { client, clientBase, CLIENTS, clients, def, kinds, roles } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book, type Recipe } from './book.ts';
import { invite, waitHere } from './steps.ts';

export const REVIEWS = 'bases.reviews';
export const reviews: FieldDef[] = [
  field('rw_what', 'За что отзыв', 'text', must), field('rw_client', 'Клиент', 'link', { linkBaseId: CLIENTS }),
  field('rw_mark', 'Оценка', 'list', { options: [choice('good', 'Всё понравилось', 'green'), choice('fine', 'В целом хорошо', 'gold'), choice('bad', 'Недоволен', 'red')] }),
  field('rw_text', 'Что сказал клиент', 'long'), field('rw_fixed', 'Что сделали', 'long'),
];
export const reviewBase = () => base('Отзывы', 'star', 'Что говорят клиенты и что вы сделали', reviews);
const fields = { clients: clients(client.agree, client.last, client.next), reviews };

export interface ClientOptions {
  /** Роль, которая пишет и звонит клиентам. Каждый ведёт только своих? Тогда тот, чей это клиент: mineOr('manager'). */
  asks?: string | Executor;
  /** Роль, которая разбирается с недовольными. */
  boss?: string;
  /** Через сколько дней после последнего визита или покупки звать снова. */
  after?: number;
  /** О чём напоминаем: «Давно не были у нас» подходит не всем. */
  text?: string;
  /** Как назван хороший ответ: в магазине договариваются не о встрече, а о заказе. */
  again?: string;
  /** false: в базе клиентов нет дня, когда их ждут (cl_next). */
  next?: boolean;
  /** Рядом есть «Записи», а у клиентов поле client.booked: кто уже записан вперёд, тех не зовут. */
  booked?: boolean;
  /** Поле клиента, где сосчитано, что у вас с ним уже в работе: сделки, поездки. Не ноль: не зовут. */
  busy?: string;
  /** Не писать имени в названии заявки: врач, психолог, юрист. */
  quiet?: boolean;
}
export const clientRecipes = ({ asks = 'manager', boss = 'owner', after = 60, next = true, booked = false, busy, quiet = false, again = 'Договорились о встрече', text = 'Здравствуйте! Давно вас не видели и будем рады встрече. Ответьте на это сообщение, и мы подберём удобное время.' }: ClientOptions = {}): Record<string, Recipe> => {
  const [who, his] = typeof asks === 'string' ? [role(asks), role(asks)] : [asks, { ...asks, ref: 'data.ra_client.@owner' } as Executor];
  return {
  client_back: {
    name: 'Вернуть давнего клиента', about: 'Клиент долго не появлялся, и ему пишут или звонят, пока он вас не забыл. Просил позже? Напомнят в названный день. Кого уже ждут, того не тревожат.', icon: 'rotate-ccw', kind: 'clients', words: 'давно не был спящий потерянный не покупал возврат клиентов вернуть реактивация',
    asks: { days: { name: 'Через сколько дней после последнего визита или покупки звать', at: 'start.shift.n', min: 1, max: 1500 } },
    def: def({
      start: { kind: 'date', baseId: CLIENTS, field: 'cl_last', shift: { n: after, unit: 'day', dir: 'after' }, time: '11:00', filter: all(...(next ? [when('cl_next', 'empty')] : []), ...(booked ? [when('cl_booked', 'eq', 0)] : []), ...(busy ? [when(busy, 'eq', 0)] : [])) }, title: quiet ? 'Клиент давно не был' : 'Давно не был: {{row.cl_name}}',
      steps: [
        // Просил позже, а сам пришёл раньше: эту дату сравнивают с новой и второй раз не зовут.
        { id: 'cb_was_step', kind: 'calc', field: field('cb_was', 'Когда был', 'date'), expr: '{row.cl_last}' },
        ...invite('cb', who, text, 'зовёт клиента, который давно не был: {{row.cl_name}}', again, waitHere([when('row.cl_last', 'gt', { ref: 'data.cb_was' }), ...(booked ? [when('row.cl_booked', 'gt', 0)] : []), ...(busy ? [when(`row.${busy}`, 'gt', 0)] : [])])),
      ],
    }),
  },
  review_ask: {
    name: 'Отзыв после работы', about: 'На следующий день каждого клиента спрашивают, всё ли хорошо, и просят оставить отзыв. Недовольный сразу попадает к управляющему.', icon: 'star', kind: 'clients', words: 'оценка качество жалоба недоволен обратная связь опрос',
    def: def({
      title: 'Отзыв: {{data.ra_client}}', form: [field('ra_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('ra_what', 'Что для него сделали', 'text', must)],
      steps: [
        { id: 'ra_wait', kind: 'wait', mode: 'time', due: { n: 1, unit: 'day' }, until: null, filter: all() },
        // Просят всех, а не только довольных: выборочно собирать хорошие отзывы площадки запрещают.
        {
          id: 'ra_say', kind: 'message', to: 'data.ra_client', text: 'Здравствуйте! Вы недавно были у нас: {{data.ra_what}}. Всё ли понравилось? Напишите пару слов в ответ, нам это важно. Будем рады и отзыву на картах.', files: [], wait: true, reply: field('ra_reply', 'Ответ клиента', 'text'), due: { n: 3, unit: 'day' },
          branches: [
            branch('ra_sent', 'Отправлено', null, condition('ra_came', 'Клиент ответил?', branch('ra_some', 'Да', all(when('step.ra_say.replied', 'eq', true))), branch('ra_none', 'Нет', null, end('ra_quiet', 'Клиент не ответил', 'ok')))),
            branch('ra_lost', 'Не вышло', null, notify('ra_tell', his, 'Клиенту {{data.ra_client}} написать некуда: позвоните, спросите, всё ли понравилось, и попросите оставить отзыв')),
          ],
        },
        task('ra_ask', his, 'узнаёт, всё ли понравилось клиенту {{data.ra_client}}: {{data.ra_what}}', workdays(1), [
          field('ra_mark', 'Оценка', 'list', { ...must, options: [choice('good', 'Всё понравилось', 'green'), choice('fine', 'В целом хорошо', 'gold'), choice('bad', 'Недоволен', 'red')] }), field('ra_text', 'Что сказал клиент', 'long', { default: ref('data.ra_reply'), hint: 'Если клиент ответил на сообщение, его слова уже здесь' }),
        ]),
        record('ra_card', 'create', REVIEWS, 'source', { rw_what: ref('data.ra_what'), rw_client: ref('data.ra_client'), rw_mark: ref('data.ra_mark'), rw_text: ref('data.ra_text') }),
        condition('ra_bad', 'Клиент недоволен?',
          branch('ra_yes', 'Да', all(when('data.ra_mark', 'eq', 'bad')),
            task('ra_fix', role(boss), 'разбирается с жалобой клиента {{data.ra_client}}', workdays(1), [field('ra_done', 'Что сделали', 'long', must)], { late: 'lead' }),
            record('ra_save', 'update', REVIEWS, 'step:ra_card', { rw_fixed: ref('data.ra_done') })),
          branch('ra_no', 'Нет', null)),
      ],
    }),
  },
  };
};
export const people = book('clients', () => clientRecipes(), fields, () => ({
  kinds: kinds('clients'), roles: roles('manager', 'owner'), bases: { clients: clientBase(fields.clients), reviews: reviewBase() },
}));
