// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Ветеринарная клиника. Запись общая с медицинским центром, а своё здесь то, что хозяин и питомец это две карточки: прививки, вес и характер у питомца, телефон и оплата у хозяина.
import type { FieldDef, Filter } from '@crm/shared/fields';
import type { Executor, FormField, Step } from '@crm/shared/process';
import { by, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { ReportConfig } from '@crm/shared/report';
import type { Block } from '@crm/shared/section';
import { all, any, back, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { change, find, self } from '../recipes/classes.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { board, calendar, onDate, unless } from '../recipes/steps.ts';
import { say } from '../recipes/terms.ts';
import { visitRecipes } from '../recipes/visits.ts';
import {
  categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, nameOnly, paymentBase, payments, REPORTS, roles, seen, service, serviceBase, SERVICES, services, visit, visitBase, VISITS, visits, visitTime,
} from './common.ts';
import { BOSS, day, except, income, missed, month, owe, start, tasks } from './front.ts';
import { base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const PETS = 'bases.pets';
const SHOTS = 'bases.pet_shots';
const KIND = [choice('cat', 'Кошка', 'orange'), choice('dog', 'Собака', 'blue'), choice('small', 'Грызун или кролик', 'gold'), choice('bird', 'Птица', 'teal'), choice('else', 'Другое', 'slate')];
const JAB = [choice('complex', 'Комплексная прививка', 'blue'), choice('rabies', 'Прививка от бешенства', 'violet'), choice('ticks', 'От клещей и блох', 'green'), choice('worms', 'От глистов', 'teal'), choice('else', 'Другое', 'slate')];
const alive = when('pet_state', 'eq', 'on');
const owners = clients(client.from, client.agree, client.last, client.address, field('pet_n', 'Питомцев', 'rollup', { linkBaseId: PETS, via: 'pet_owner', op: 'count', where: all(alive) }));
const list = services(service.open, service.who, service.share, service.prep, field('pet_again', 'Повторить через, дней', 'number', { hint: 'Для прививок и обработок. Срок назначает врач, здесь только подсказка' }));
const pets: FieldDef[] = [
  field('pet_name', 'Кличка', 'text', must), field('pet_owner', 'Хозяин', 'link', { ...must, linkBaseId: CLIENTS }), field('pet_kind', 'Кто это', 'list', { options: KIND }), field('pet_breed', 'Порода', 'text'),
  field('pet_sex', 'Пол', 'list', { options: [choice('male', 'Мальчик', 'blue'), choice('female', 'Девочка', 'pink'), choice('neuter', 'Кастрирован', 'teal'), choice('spay', 'Стерилизована', 'violet')] }), field('pet_born', 'Родился', 'date'),
  field('pet_weight', 'Вес, кг', 'number', { hint: 'Обновляет врач на приёме: по нему считают дозу' }), field('pet_mood', 'Характер', 'list', { options: [choice('calm', 'Спокойный', 'green'), choice('fear', 'Боится', 'gold'), choice('bites', 'Кусается', 'red')] }),
  field('pet_care', 'Аллергии и болезни', 'long'), field('pet_chip', 'Номер чипа', 'text'), field('pet_photo', 'Фото', 'file'),
  field('pet_last', 'Был последний раз', 'date', { hint: 'Ставит процесс, когда приём прошёл' }), field('pet_next', 'Когда позвать на осмотр', 'date', { hint: 'Через год после приёма ставится сам. Поменять можно в любой момент' }),
  field('pet_ahead', 'Записан вперёд', 'rollup', { linkBaseId: VISITS, via: 'pet_link', op: 'count', where: all(when('vi_status', 'in', ['wait', 'sure'])) }),
  field('pet_state', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Наблюдается', 'green'), choice('left', 'Больше не ходит', 'slate'), choice('gone', 'Умер', 'slate')], hint: 'Поставили «Умер», и система больше никогда не напишет хозяину об этом питомце' }),
];
const shots: FieldDef[] = [
  field('jab_name', 'Что и кому', 'text', { hint: 'Заполнит процесс' }), field('jab_pet', 'Питомец', 'link', { ...must, linkBaseId: PETS }), field('jab_client', 'Хозяин', 'link', { linkBaseId: CLIENTS }), field('jab_what', 'Что сделали', 'list', { ...must, options: JAB }), field('jab_drug', 'Препарат и серия', 'text'),
  field('jab_done', 'Когда', 'date'), field('jab_next', 'Повторить', 'date', { hint: 'За две недели до этого дня хозяина позовут' }),
  field('jab_status', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Действует', 'green'), choice('again', 'Сделали новую', 'blue'), choice('no', 'Отказались', 'red'), choice('off', 'Больше не нужно', 'slate')] }),
];
const book = visits(
  visitTime({ by: 'vi_master', roles: ['roles.doctor'], serviceWho: ['sv_who'], minutes: 30, step: 15, hours: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '20:00' }, { days: [6, 7], from: '10:00', to: '16:00' }] }),
  field('pet_link', 'Питомец', 'link', { linkBaseId: PETS }), field('pet_ask', 'Когда узнать, как он', 'date', { hint: 'Ставит врач после приёма: в этот день ресепшен позвонит хозяину' }), visit.sum, visit.earned, visit.done, visit.files,
);
const bases: Record<string, FieldDef[]> = { clients: owners, price_list: list, pets, visits: book, pet_shots: shots, payments: payments() };

const doctor: Executor = { kind: 'ref', ref: 'row.vi_master', otherwise: { kind: 'role', roleId: 'roles.doctor', team: 'any' } };
const pause = (id: string, n: number, unit: 'day' | 'workday'): Step => ({ id, kind: 'wait', mode: 'time', due: { n, unit }, until: null, filter: all() });
const asked = (id: string, x: string): Partial<FormField> => ({ showWhen: all(when(id, 'eq', x)), requiredWhen: all(when(id, 'eq', x)) });

/** Питомец этого хозяина: выбрали в форме, нашли по кличке или завели карточку. В календаре видно и кличку, и хозяина. */
const petCard = ({ p, n, card, client: who }: { p: 'bk' | 'bd'; n: number; card: string; client: string }): Step[] => {
  const link = (id: string, pet: string): Step => record(`${p}_pet_${id}${n}`, 'update', VISITS, `step:${card}`, { pet_link: ref(pet), vi_name: { expr: `текст({data.${p}_pet}; ", "; {step.${card}.vi_name})` } });
  const search: Step[] = [
    find(`${p}_pet_find${n}`, PETS, all(when('pet_owner', 'has', { ref: who }), when('pet_name', 'eq', { ref: `data.${p}_pet` }))),
    condition(`${p}_pet_known${n}`, 'Такой питомец уже есть?', branch(`${p}_pet_old${n}`, 'Да', all(when(`step.${p}_pet_find${n}.rowId`, 'filled')), link('set', `step.${p}_pet_find${n}.rowId`)),
      branch(`${p}_pet_new${n}`, 'Нет', null, record(`${p}_pet_add${n}`, 'create', PETS, 'source', { pet_name: ref(`data.${p}_pet`), pet_owner: ref(who), pet_kind: ref(`data.${p}_kind`), pet_state: val('on') }), link('put', `step.${p}_pet_add${n}.rowId`))),
  ];
  return p === 'bk' ? search : [condition(`bd_pet_has${n}`, 'Питомца выбрали?', branch(`bd_pet_yes${n}`, 'Да', all(when('data.bd_known', 'filled')), record(`bd_pet_pick${n}`, 'update', VISITS, `step:${card}`, { pet_link: ref('data.bd_known'), vi_name: { expr: `текст({data.bd_known.pet_name}; ", "; {step.${card}.vi_name})` } })), branch(`bd_pet_no${n}`, 'Нет', null, ...search))];
};
/** Врач после приёма: что нашёл, вес, прививка и нужно ли позвонить. */
const afterVisit: Step[] = [
  task('vcl_said', doctor, 'записывает осмотр и назначения: {{row.vi_name}}', workdays(1), [
    field('vcl_done', 'Осмотр и назначения', 'long', { ...must, personal: true }), field('vcl_weight', 'Вес, кг', 'number', { default: ref('row.pet_link.pet_weight') }), field('vcl_files', 'Снимки и анализы', 'file', { personal: true }),
    field('vcl_jab', 'Прививка или обработка', 'list', { options: JAB, hint: 'Пусто, если не делали' }), field('vcl_drug', 'Препарат и серия', 'text', { showWhen: all(when('vcl_jab', 'filled')) }),
    field('vcl_next', 'Когда повторить', 'date', { showWhen: all(when('vcl_jab', 'filled')), default: { expr: 'если(пусто({row.vi_service.pet_again}); ""; плюсдней(сегодня(); {row.vi_service.pet_again}))' }, hint: 'Срок ставите вы, по препарату' }),
    field('vcl_call', 'Через сколько дней узнать, как он', 'number', { hint: 'После операции или тяжёлого лечения. Пусто: звонить не нужно' }),
  ], { late: 'lead' }),
  record('vcl_save', 'update', VISITS, 'source', { vi_done: ref('data.vcl_done'), vi_files: ref('data.vcl_files') }),
  condition('vcl_pet', 'Питомец указан?', branch('vcl_pet_yes', 'Да', all(when('row.pet_link', 'filled')),
    record('vcl_card', 'update', PETS, 'ref:row.pet_link', { pet_weight: ref('data.vcl_weight'), pet_last: ref('today'), pet_next: { expr: 'плюсдней(сегодня(); 365)' } }),
    condition('vcl_shot', 'Сделали прививку?', branch('vcl_shot_yes', 'Да', all(when('data.vcl_jab', 'filled')),
      // Новая прививка закрывает прежнюю такую же: напоминание о ней уже не придёт.
      change('vcl_old', SHOTS, all(when('jab_pet', 'has', { ref: 'row.pet_link' }), when('jab_what', 'eq', { ref: 'data.vcl_jab' }), when('jab_status', 'eq', 'on')), { jab_status: val('again') }),
      record('vcl_put', 'create', SHOTS, 'source', { jab_name: { expr: 'текст({row.pet_link.pet_name}; ": "; {data.vcl_jab})' }, jab_pet: ref('row.pet_link'), jab_client: ref('row.vi_client'), jab_what: ref('data.vcl_jab'), jab_drug: ref('data.vcl_drug'), jab_done: ref('today'), jab_next: ref('data.vcl_next'), jab_status: val('on') })),
    branch('vcl_shot_no', 'Нет', null)),
    condition('vcl_care', 'Узнать, как он?', branch('vcl_care_yes', 'Да', all(when('data.vcl_call', 'gt', 0)), record('vcl_ask', 'update', VISITS, 'source', { pet_ask: { expr: 'плюсдней(сегодня(); {data.vcl_call})' } })), branch('vcl_care_no', 'Нет', null))), branch('vcl_pet_no', 'Нет', null)),
];

const visiting = () => {
  const shared = visitRecipes({
    again: false, sum: true, from: true, cash: ['desk', 'owner'], rule: 'Если не сможем прийти, предупредим не позже чем за сутки', booked: petCard,
    ask: { form: [field('bk_pet', 'Кличка', 'text', must), field('bk_kind', 'Кто это', 'list', { ...must, options: KIND })], set: {} },
    askDesk: {
      form: [
        field('bk_known', 'Питомец', 'link', { linkBaseId: PETS, showWhen: all(when('bd_client', 'filled')), where: all(alive, when('pet_owner', 'has', { ref: 'data.bd_client' })), hint: 'Нет в списке? Оставьте пустым и впишите кличку' }),
        field('bk_pet', 'Кличка', 'text', { showWhen: all(when('bd_known', 'empty')), requiredWhen: all(when('bd_known', 'empty')) }), field('bk_kind', 'Кто это', 'list', { options: KIND, showWhen: all(when('bd_known', 'empty')) }),
      ], set: {},
    },
    remind: {
      text: 'Здравствуйте! Ждём вас с питомцем: {{row.vi_at}}. {{row.vi_service.cn_prep}} Планы изменились? Ответьте на это сообщение, и мы подберём другое время.',
      call: 'напоминает хозяину о записи: {{row.vi_name}}, {{row.vi_at}}. {{row.vi_service.cn_prep}}',
    },
    close: { came: afterVisit },
  });
  return { ...shared, visit_close: { ...shared.visit_close, about: 'Ресепшен отмечает приход и оплату, врач пишет осмотр, вес и прививку. После операции система сама напомнит позвонить хозяину и узнать, как питомец.' } };
};

const flows = () => ({
  ...tuned(visiting(), bases, 'visit_link', 'visit_desk', 'visit_remind', 'visit_close', 'visit_cancel', 'visit_share'),
  // Отдельно от визита: врач свои визиты видит, а телефон хозяина ему не нужен.
  pet_ask: process({
    group: null, name: 'Узнать, как питомец', about: 'В день, который назвал врач, ресепшен звонит хозяину. Стало хуже? Врач узнает сразу. Питомца больше нет? Никто не позвонит.', icon: 'heart', kind: 'clients',
    def: def({
      start: { kind: 'date', baseId: VISITS, field: 'pet_ask', shift: { n: 0, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('pet_link', 'filled'), when('vi_status', 'eq', 'came')) }, title: 'Узнать, как он: {{row.vi_name}}',
      steps: [
        unless('vcr_still', 'Питомца больше нет', all(when('pet_state', 'ne', 'on')), [task('vcr_ring', role('desk'), 'узнаёт, как себя чувствует питомец после приёма: {{row.vi_name}}, {{row.vi_client.cl_phone}}', workdays(1), [
          field('vcr_how', 'Как он', 'list', { ...must, options: [choice('good', 'Всё хорошо', 'green'), choice('worse', 'Стало хуже', 'red'), choice('gone', 'Умер', 'slate')], hint: 'Стало хуже? Сразу запишите кнопкой «Записать клиента»' }), field('vcr_words', 'Что сказал хозяин', 'long'),
        ], { late: 'lead' })], { baseId: PETS, target: 'ref:row.pet_link', then: [end('vcr_stop', 'Звонить не нужно', 'ok')] }),
        condition('vcr_what', 'Как он?',
          branch('vcr_worse', 'Стало хуже', all(when('data.vcr_how', 'eq', 'worse')), notify('vcr_tell', doctor, 'После приёма стало хуже: {{row.vi_name}}. {{data.vcr_words}}')),
          branch('vcr_gone', 'Умер', all(when('data.vcr_how', 'eq', 'gone')), record('vcr_last', 'update', PETS, 'ref:row.pet_link', { pet_state: val('gone') })),
          branch('vcr_fine', 'Всё хорошо', null)),
      ],
    }),
  }, bases),
  pet_shot: process({
    group: 'clients', gain: 'Каждый питомец возвращается хотя бы раз в год, а списков в тетради больше нет.',
    name: 'Пора на прививку', about: 'Заранее, до срока, хозяину пишут, а кто не записался, тому звонят. Кто уже записан, того не тревожат. Умершего питомца система не вспомнит.', icon: 'bell', kind: 'clients',
    asks: { days: { name: 'За сколько дней до срока напомнить', at: 'start.shift.n', max: 90 } },
    def: def({
      start: { kind: 'date', baseId: SHOTS, field: 'jab_next', shift: { n: 14, unit: 'day', dir: 'before' }, time: '11:00', missed: true, filter: all(when('jab_status', 'eq', 'on')) }, title: 'Пора повторить: {{row.jab_name}}',
      steps: [
        condition('vjb_first', 'Нужно напомнить?', branch('vjb_calm', 'Нет', any(when('row.jab_pet.pet_state', 'ne', 'on'), when('row.jab_pet.pet_ahead', 'gt', 0)), end('vjb_skip', 'Напоминать не нужно', 'ok')), branch('vjb_go', 'Да', null)),
        say('vjb', 'row.jab_client', 'Здравствуйте! У питомца {{row.jab_pet}} до {{row.jab_next}} подходит срок: {{row.jab_what}}. Ответьте на это сообщение, и мы подберём удобное время.'),
        condition('vjb_sent2', 'Сообщение ушло?', branch('vjb_sent_yes', 'Да', all(when('step.vjb_say.sent', 'eq', true)), pause('vjb_reply', 2, 'workday')), branch('vjb_sent_no', 'Нет', null)),
        condition('vjb_now', 'Что с прививкой?',
          branch('vjb_done', 'Записан или уже не нужно', any(when('row.jab_status', 'ne', 'on'), when('row.jab_pet.pet_ahead', 'gt', 0)), end('vjb_end', 'Напоминать больше не нужно', 'ok')),
          branch('vjb_open', 'Не записан', null,
            unless('vjb_still', 'Уже не нужно', all(when('jab_status', 'ne', 'on')), [task('vjb_call', role('desk'), 'зовёт на прививку: {{row.jab_name}}, до {{row.jab_next}}. {{row.jab_client}}, {{row.jab_client.cl_phone}}. {{data.vjb_how}}', workdays(2), [
              field('vjb_said', 'Чем закончилось', 'list', { ...must, options: [choice('yes', 'Записали', 'green'), choice('later', 'Просит позже', 'gold'), choice('no', 'Отказались', 'red'), choice('gone', 'Умер', 'slate')], hint: 'Записывайте кнопкой «Записать клиента»' }), field('vjb_day', 'Когда напомнить', 'date', asked('vjb_said', 'later')),
            ], { late: 'lead' })], { then: [end('vjb_off', 'Напоминать больше не нужно', 'ok')] }),
            condition('vjb_what', 'Чем закончилось?',
              branch('vjb_later', 'Просит позже', all(when('data.vjb_said', 'eq', 'later')), { id: 'vjb_wait', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.vjb_day', filter: all() }, back('vjb_back', 'vjb_now')),
              branch('vjb_no', 'Отказались', all(when('data.vjb_said', 'eq', 'no')), record('vjb_lost', 'update', SHOTS, 'source', { jab_status: val('no') })),
              branch('vjb_gone', 'Умер', all(when('data.vjb_said', 'eq', 'gone')), record('vjb_pet', 'update', PETS, 'ref:row.jab_pet', { pet_state: val('gone') })),
              branch('vjb_yes', 'Записали', null)))),
      ],
    }),
  }, bases),
  pet_back: process({
    group: null, name: 'Пора на осмотр', about: 'Питомца не было год: ресепшен зовёт на осмотр. Просят позже? Напомнят в названный день.', icon: 'rotate-ccw', kind: 'clients',
    def: onDate('vbk', {
      base: PETS, field: 'pet_next', shift: { n: 0, unit: 'day', dir: 'before' }, open: [alive, when('pet_ahead', 'eq', 0)], gone: [when('pet_state', 'ne', 'on'), when('pet_ahead', 'gt', 0)], title: 'Пора на осмотр: {{row.pet_name}}', who: role('desk'), ask: 'зовёт на осмотр: {{row.pet_name}}, {{row.pet_owner}}, {{row.pet_owner.cl_phone}}', due: workdays(2), question: ['Чем закончилось', 'Чем закончилось?'],
      next: { id: 'later', label: 'Просят позже', color: 'gold', day: 'Когда напомнить' },
      ends: [
        { id: 'yes', label: 'Записали', color: 'green', set: { pet_next: CLEAR } }, { id: 'left', label: 'Больше не придут', color: 'slate', set: { pet_next: CLEAR, pet_state: val('left') } }, { id: 'gone', label: 'Умер', color: 'slate', set: { pet_next: CLEAR, pet_state: val('gone') } },
      ],
    }),
  }, bases),
  pet_gone: process({
    group: null, name: 'Питомца больше нет', about: 'Отметили «Умер» или «Больше не ходит», и напоминания о прививках, осмотрах и записях об этом питомце прекращаются сразу.', icon: 'circle-x', kind: 'clients',
    def: def({
      start: { kind: 'row', baseId: PETS, on: 'change', filter: all(when('pet_state', 'in', ['gone', 'left'])) }, title: 'Напоминаний больше не будет: {{row.pet_name}}',
      steps: [
        self('vgn_self', PETS), change('vgn_shots', SHOTS, all(when('jab_pet', 'has', { ref: 'step.vgn_self.rowId' }), when('jab_status', 'eq', 'on')), { jab_status: val('off') }),
        change('vgn_visits', VISITS, all(when('pet_link', 'has', { ref: 'step.vgn_self.rowId' }), when('vi_status', 'in', ['wait', 'sure'])), { vi_status: val('cancel') }), record('vgn_day', 'update', PETS, 'source', { pet_next: CLEAR }),
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes({ asks: 'desk' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const table = (id: string, title: string, baseId: string, columns: string[], filter: Filter, width: Block['width'] = 'full'): Block => ({ id, kind: 'base', width, title, baseId, view: 'table', field: null, columns, filter });
const due = (title: string): Block => table('shots', title, SHOTS, ['jab_name', 'jab_client', 'jab_next'], only(is('jab_status', 'eq', 'on'), is('jab_next', 'filled'), is('jab_next', 'soon', 30)));
const kept: ReportConfig = report('base', SHOTS, { view: 'table', period: period('year', 'jab_next'), groups: [by('jab_what')], measures: [amount('n', 'Подошёл срок'), amount('again', 'Повторили', only(is('jab_status', 'eq', 'again'))), amount('no', 'Отказались', only(is('jab_status', 'eq', 'no')), 'down')] });

export const vet: Builtin = {
  id: 'vet', icon: 'heart', name: 'Ветеринарная клиника',
  about: 'У хозяина своя карточка, у каждого питомца своя: вес, болезни, характер и прививки. Система сама зовёт на прививку в срок и напоминает позвонить после операции.',
  group: 'health', words: 'ветклиника ветеринар ветврач животные питомцы кошки собаки прививка вакцинация груминг зоосалон зоогостиница',
  fits: ['Ветеринарный кабинет', 'Прививочный кабинет для животных', 'Груминг с картой питомца'],
  lacks: 'Не заменяет обязательную медицинскую карту животного, учёт сильных препаратов и отчёты, которые требует ваша страна. Сроки прививок назначает врач. Выездов нет: адрес при записи не спрашивают, и времени на дорогу между визитами не остаётся. Кассы и связи с лабораторией нет.', later: ['telegram', 'mail', 'site'],
  examples: {
    price_list: [
      { sv_name: 'Первичный приём', sv_minutes: 30, sv_open: true }, { sv_name: 'Повторный приём', sv_minutes: 20, sv_open: true }, { sv_name: 'Комплексная прививка', sv_minutes: 20, sv_open: true, pet_again: 365 }, { sv_name: 'Прививка от бешенства', sv_minutes: 15, sv_open: true, pet_again: 365 },
      { sv_name: 'Обработка от клещей', sv_minutes: 15, sv_open: true, pet_again: 30 }, { sv_name: 'УЗИ', sv_minutes: 30, sv_open: true, cn_prep: 'Не кормите питомца 8 часов до визита.' }, { sv_name: 'Анализ крови', sv_minutes: 15, sv_open: true, cn_prep: 'Не кормите питомца 8 часов, вода можно.' },
      { sv_name: 'Стерилизация', sv_minutes: 120, cn_prep: 'Не кормите питомца 12 часов до операции. Точные условия скажет врач.' }, { sv_name: 'Чистка зубов', sv_minutes: 60, cn_prep: 'Не кормите питомца 12 часов до визита.' }, { sv_name: 'Стрижка когтей', sv_minutes: 15, sv_open: true },
    ],
  },
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'masters', 'paid', 'debts', 'visits', 'services', 'from'),
        { name: 'Возвращаются ли на прививки', about: 'Скольким питомцам в этом году подошёл срок, сколько повторили и сколько отказались', roles: ['owner'], config: kept },
        { name: 'Каких питомцев лечим', about: 'Сколько у вас кошек, собак и остальных под наблюдением', roles: ['owner'], config: report('base', PETS, { view: 'shares', period: period('all'), filter: only(is('pet_state', 'eq', 'on')), groups: [by('pet_kind')], measures: [amount('n', 'Питомцев')] }) },
      ],
      sections: [
        { name: 'Приём питомцев', icon: 'calendar', roles: ['desk', 'owner'], blocks: [tasks, start('Начать', 'visit_desk'), day('Кто сегодня придёт', 'pet_link'), due('Кому пора на прививку в этом месяце'), owe] },
        {
          name: 'Мои приёмы', icon: 'stethoscope', roles: ['doctor'],
          blocks: [day('Кого ко мне привезут', 'pet_link'), tasks, table('pets', 'Питомцы', PETS, ['pet_name', 'pet_kind', 'pet_breed', 'pet_weight', 'pet_mood', 'pet_care', 'pet_last'], only(is('pet_state', 'eq', 'on'))), month('mine', 'Принято за месяц', { filter: only(is('vi_status', 'eq', 'came'), is('vi_master', 'eq', { ref: 'me' })) })],
        },
        {
          name: 'Дела ветклиники', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            text('begin', '# С чего начать\n- **Врачи.** Добавьте их на странице «Сотрудники» с ролью «Врач»: пока их нет, записаться не к кому. Принимаете сами? Дайте эту роль и себе.\n- **Услуги.** Впишите цены, а у прививок и обработок через сколько дней их повторять.\n- **Процент врачу.** Впишите его у услуги в поле «Исполнителю, %»: он начислится сам, когда отмечено, что клиент пришёл. Пусто: ничего не начисляется.\n- **Часы.** Записаться можно по будням с 9:00 до 20:00 и в выходные до 16:00. Поменять: база «Записи», поле «Время».\n- **Ссылка для хозяев.** Откройте процесс «Запись по ссылке», шаг «Старт», и поставьте ссылку на сайт и на карты.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks,
            income, month('came', 'Приёмов за месяц', { measures: [amount('n', 'Приёмов')] }), missed, show('masters', 'half', 'Кто сколько принял', REPORTS.masters.config), show('kept', 'half', 'Возвращаются ли на прививки', kept), show('debts', 'half', 'Кто должен', REPORTS.debts.config), table('jobs', 'Услуги: цены и кто делает', SERVICES, ['sv_name', 'sv_price', 'sv_minutes', 'sv_who', 'sv_share', 'pet_again', 'cn_prep', 'sv_open'], only()),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('visits', 'clients', 'payments'), roles: roles('desk', 'doctor', 'owner'), inbox: INBOX, processes: flows(),
      bases: {
        ...CORE.bases, clients: clientBase(owners, 'Хозяева: как с ними связаться и сколько у них питомцев'), price_list: serviceBase(list, 'Приёмы, прививки и процедуры: сколько длятся и стоят, как подготовить питомца'),
        pets: { ...base('Питомцы', 'heart', 'Карточка животного: вес, болезни, характер и когда был', pets), views: board('pet_state') }, visits: visitBase(book, 'Кто, с кем, когда и к какому врачу записан'),
        pet_shots: { ...base('Прививки и обработки', 'shield', 'Что сделали каждому питомцу и когда повторить', shots), views: { ...calendar('jab_next'), ...board('jab_status') } }, payments: paymentBase(bases.payments),
      },
      rights: {
        desk: {
          ...v.rights('desk'), inbox: 'all',
          bases: { clients: work, price_list: { ...look, hidden: ['sv_share'] }, pets: work, visits: { ...work, hidden: ['vi_earned'], readonly: ['vi_closed'] }, pet_shots: work, payments: { ...work, readonly: ['pm_booked'] } }, kinds: { visits: run('own'), clients: { ...run('own'), start: false }, payments: { ...run('all'), start: false } },
        },
        // Врач видит всех питомцев и их историю, а телефоны хозяев и деньги нет. Свои начисления каждый видит у себя.
        doctor: {
          ...v.rights('doctor'), caps: ['personal'],
          bases: { clients: nameOnly, price_list: look, pets: { ...work, create: false, readonly: ['pet_owner'] }, visits: { ...own, view: 'all', create: false, readonly: except(book, 'vi_status', 'vi_done', 'vi_files', 'vi_note'), hidden: ['vi_sum', 'vi_earned'] }, pet_shots: work }, kinds: { visits: { ...run('own'), start: false } },
        },
        owner: { ...v.rights('owner'), inbox: 'all', caps: BOSS, bases: { clients: keep, price_list: keep, pets: keep, visits: keep, pet_shots: keep, payments: keep, staff: work }, kinds: { visits: lead, clients: lead, payments: lead } },
      },
    };
  },
};
