// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { FieldDef } from '@crm/shared/fields';
import { all, branch, choice, condition, field, must, record, ref, task, when, workdays } from '../../../seed/processes.ts';
import { clientBase, CLIENTS, clients, def, kinds, roles } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book } from './book.ts';

const REVIEWS = 'bases.reviews';
const reviews: FieldDef[] = [
  field('rw_what', 'За что отзыв', 'text', must), field('rw_client', 'Клиент', 'link', { linkBaseId: CLIENTS }),
  field('rw_mark', 'Оценка', 'list', { options: [choice('good', 'Всё понравилось', 'green'), choice('fine', 'В целом хорошо', 'gold'), choice('bad', 'Недоволен', 'red')] }),
  field('rw_text', 'Что сказал клиент', 'long'), field('rw_fixed', 'Что сделали', 'long'),
];
const fields = { clients: clients(), reviews };

export const people = book('clients', () => ({
  review_ask: {
    name: 'Отзыв после работы', about: 'На следующий день клиента спрашивают, всё ли хорошо. Недовольный сразу попадает к управляющему, а не в интернет.', icon: 'star', kind: 'clients', words: 'оценка качество жалоба недоволен обратная связь опрос',
    def: def({
      title: 'Отзыв: {{data.ra_client}}', form: [field('ra_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('ra_what', 'Что для него сделали', 'text', must)],
      steps: [
        { id: 'ra_wait', kind: 'wait', mode: 'time', due: { n: 1, unit: 'day' }, until: null, filter: all() },
        task('ra_ask', role('manager'), 'спрашивает клиента {{data.ra_client}}, всё ли понравилось', workdays(1), [
          field('ra_mark', 'Оценка', 'list', { ...must, options: [choice('good', 'Всё понравилось', 'green'), choice('fine', 'В целом хорошо', 'gold'), choice('bad', 'Недоволен', 'red')] }), field('ra_text', 'Что сказал клиент', 'long'),
        ]),
        record('ra_card', 'create', REVIEWS, 'source', { rw_what: ref('data.ra_what'), rw_client: ref('data.ra_client'), rw_mark: ref('data.ra_mark'), rw_text: ref('data.ra_text') }),
        condition('ra_bad', 'Клиент недоволен?',
          branch('ra_yes', 'Да', all(when('data.ra_mark', 'eq', 'bad')),
            task('ra_fix', role('owner'), 'разбирается с жалобой клиента {{data.ra_client}}', workdays(1), [field('ra_done', 'Что сделали', 'long', must)], { late: 'lead' }),
            record('ra_save', 'update', REVIEWS, 'step:ra_card', { rw_fixed: ref('data.ra_done') })),
          branch('ra_no', 'Нет', null)),
      ],
    }),
  },
}), fields, () => ({
  kinds: kinds('clients'), roles: roles('manager', 'owner'),
  bases: { clients: clientBase(fields.clients), reviews: base('Отзывы', 'star', 'Что говорят клиенты и что вы сделали', reviews) },
}));
