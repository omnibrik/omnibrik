// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// До приёма и вместо приёма: анкета, мероприятие, лист ожидания.
import type { FieldDef } from '@crm/shared/fields';
import { all, any, branch, choice, condition, end, field, must, notify, record, ref, task, val, when } from '../../../seed/processes.ts';
import { clientBase, CLIENTS, clients, def, kinds, roles, serviceBase, services, visitBase, VISITS, visits, visitTime } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book } from './book.ts';
import { board, calendar, count, howMany, tell, withClient } from './steps.ts';

const INTAKES = 'bases.intake_forms';
const intakes: FieldDef[] = [
  field('itk_name', 'Кто ответил', 'text', must), field('itk_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('itk_day', 'Когда', 'date'), field('itk_want', 'С чем обращается', 'long', { personal: true }), field('itk_health', 'Что важно знать о здоровье', 'long', { personal: true }), field('itk_files', 'Файлы', 'file', { personal: true }),
];
const HAPPENINGS = 'bases.happenings';
const happenings: FieldDef[] = [
  field('hpn_name', 'Мероприятие', 'text', must), field('hpn_at', 'Когда', 'datetime', must), field('hpn_where', 'Где', 'text', { hint: 'Адрес или ссылка на трансляцию' }), field('hpn_left', 'Свободных мест', 'number', { ...must, hint: 'Убавляется само, когда кто-то записался' }), field('hpn_open', 'Запись открыта', 'bool'), field('hpn_about', 'О чём', 'long'),
];
const GUESTS = 'bases.event_guests';
const guests: FieldDef[] = [
  field('egu_name', 'Гость', 'text', must), field('egu_phone', 'Телефон', 'phone'), field('egu_email', 'Почта', 'email'), field('egu_event', 'Куда записан', 'link', { linkBaseId: HAPPENINGS }),
  field('egu_status', 'Статус', 'list', { initial: { value: 'yes' }, options: [choice('yes', 'Придёт', 'green'), choice('wait', 'Ждёт места', 'gold'), choice('no', 'Не придёт', 'slate')] }), field('egu_ring', 'Нужно позвонить', 'bool', { hint: 'Напоминание сообщением не ушло' }),
];
const QUEUE = 'bases.waiting_list';
const queue: FieldDef[] = [
  field('wtl_name', 'Кто ждёт', 'text', must), field('wtl_phone', 'Телефон', 'phone'), field('wtl_want', 'На что и когда удобно', 'text'), field('wtl_status', 'Статус', 'list', { initial: { value: 'wait' }, options: [choice('wait', 'Ждёт', 'gold'), choice('done', 'Записали', 'green'), choice('off', 'Больше не нужно', 'slate')] }),
];
const fields = { clients: clients(), price_list: services(), visits: visits(visitTime({ by: 'vi_master', roles: ['roles.master'] })), intake_forms: intakes, happenings, event_guests: guests, waiting_list: queue };
const here = when('egu_event', 'eq', { ref: 'step.evr_self.rowId' });
const later = any(when('row.vi_at', 'gt', { ref: 'now' }), when('row.vi_was', 'gt', { ref: 'now' }));

export const events = book('visits', () => ({
  intake: {
    name: 'Анкета перед приёмом', about: 'Клиент отвечает на вопросы дома, и время приёма не уходит на бумаги. Здоровье видят только те, кому вы это открыли.', icon: 'clipboard-check', kind: 'visits', words: 'опросник вопросы до визита первичный пациент аллергия анамнез бриф ссылка',
    def: def({
      start: { kind: 'link' }, title: 'Новая анкета',
      form: [
        field('int_name', 'Как вас зовут', 'text', must), field('int_phone', 'Телефон', 'phone', must), field('int_want', 'С чем вы к нам', 'long', { ...must, personal: true }), field('int_health', 'Что важно знать о здоровье', 'long', { personal: true, hint: 'Аллергия, лекарства, ограничения. Пусто, если ничего такого нет' }), field('int_files', 'Снимки, справки, фото', 'file', { personal: true }),
        field('int_rule', 'Можно хранить эти ответы, чтобы подготовиться к встрече', 'bool', { ...must, onlyYes: true }),
      ],
      steps: [
        record('int_card', 'create', INTAKES, 'source', { itk_name: ref('data.int_name'), itk_day: ref('today'), itk_want: ref('data.int_want'), itk_health: ref('data.int_health'), itk_files: ref('data.int_files') }),
        ...withClient('int', { name: 'data.int_name', phone: 'data.int_phone', family: true }, (client, n) => [record(`int_link${n}`, 'update', INTAKES, 'step:int_card', { itk_client: ref(client) })]),
        // Имён и диагнозов в уведомлении нет: его видно на экране телефона.
        condition('int_care', 'Есть важное о здоровье?', branch('int_yes', 'Да', all(when('data.int_health', 'filled')), notify('int_tell', role('master'), 'В новой анкете есть важное о здоровье. Откройте базу «Анкеты» до приёма')), branch('int_no', 'Нет', null)),
        end('int_end', 'Спасибо! Ответы получили, ждём вас', 'ok'),
      ],
    }),
  },
  event_join: {
    name: 'Запись на мероприятие', about: 'Гости записываются сами по ссылке, а мест не раздадут больше, чем есть. Кому не хватило, тот попадает в лист ожидания.', icon: 'calendar', kind: 'visits', words: 'регистрация мастер-класс вебинар семинар встреча концерт билет гости участники набор группа',
    def: def({
      start: { kind: 'link' }, title: 'Гость: {{data.evj_name}}, {{data.evj_event}}',
      form: [
        field('evj_event', 'Куда записаться', 'link', { ...must, linkBaseId: HAPPENINGS, where: all(when('hpn_open', 'eq', true), when('hpn_at', 'gt', { ref: 'now' })), outside: { show: ['hpn_at', 'hpn_where', 'hpn_left'] } }), field('evj_name', 'Как вас зовут', 'text', must), field('evj_phone', 'Телефон', 'phone', must), field('evj_email', 'Почта', 'email', { hint: 'Пришлём напоминание' }),
      ],
      steps: [
        { id: 'evj_find', kind: 'record', op: 'find', baseId: GUESTS, target: 'filter', filter: all(when('egu_phone', 'eq', { ref: 'data.evj_phone' }), when('egu_event', 'eq', { ref: 'data.evj_event' }), when('egu_status', 'ne', 'no')), set: [] },
        condition('evj_twice', 'Уже записан?', branch('evj_old', 'Да', all(when('step.evj_find.rowId', 'filled')), end('evj_known', 'Вы уже записаны, ждём вас', 'ok')), branch('evj_new', 'Нет', null)),
        {
          ...record('evj_take', 'update', HAPPENINGS, 'ref:data.evj_event', {}), set: [{ fieldId: 'hpn_left', op: 'sub', value: val(1), min: val(0) }],
          branches: [
            branch('evj_enough', 'Хватило', null, record('evj_card', 'create', GUESTS, 'source', { egu_name: ref('data.evj_name'), egu_phone: ref('data.evj_phone'), egu_email: ref('data.evj_email'), egu_event: ref('data.evj_event'), egu_status: val('yes') }), end('evj_ok', 'Вы записаны. Ждём вас', 'ok')),
            branch('evj_short', 'Не хватило', null, record('evj_queue', 'create', GUESTS, 'source', { egu_name: ref('data.evj_name'), egu_phone: ref('data.evj_phone'), egu_email: ref('data.evj_email'), egu_event: ref('data.evj_event'), egu_status: val('wait') }), notify('evj_tell', role('manager'), 'Мест не хватило, гость ждёт: {{data.evj_event}}'), end('evj_wait', 'Мест уже нет. Мы записали вас в лист ожидания и позвоним, если место освободится', 'ok')),
          ],
        },
      ],
    }),
  },
  event_remind: {
    name: 'Напомнить гостям', about: 'Перед мероприятием каждый гость получает напоминание, когда и где вас ждут. Кому сообщение не ушло, тому позвонят.', icon: 'bell', kind: 'visits', words: 'напоминание участникам мероприятие завтра регистрация явка рассылка гостям',
    asks: { days: { name: 'За сколько дней напомнить', at: 'start.shift.n', min: 1, max: 30 } },
    def: def({
      start: { kind: 'date', baseId: HAPPENINGS, field: 'hpn_at', shift: { n: 1, unit: 'day', dir: 'before' }, time: '12:00', missed: true, filter: all(when('hpn_at', 'gt', { ref: 'now' })) }, title: 'Напомнить гостям: {{row.hpn_name}}, {{row.hpn_at}}',
      steps: [
        // Строка, с которой началась заявка: по ней находят гостей именно этого мероприятия.
        { id: 'evr_self', kind: 'record', op: 'find', baseId: HAPPENINGS, target: 'filter', filter: all(when('@no', 'eq', { ref: 'row.@no' })), set: [] },
        {
          id: 'evr_all', kind: 'each', title: 'Напомнить каждому гостю', baseId: GUESTS, filter: all(here, when('egu_status', 'eq', 'yes')), order: 'old', limit: 5000, sum: null,
          branches: [branch('evr_one', 'Каждый гость', null, tell('evr_say', 'step.evr_all.rowId', 'Здравствуйте, {{step.evr_all.egu_name}}! Напоминаем: {{row.hpn_name}}, {{row.hpn_at}}, {{row.hpn_where}}. Ждём вас. Планы изменились? Ответьте на это сообщение.', record('evr_mark', 'update', GUESTS, 'step:evr_all', { egu_ring: val(true) })))],
        },
        howMany('evr_ring', 'Скольким позвонить', GUESTS, all(here, when('egu_status', 'eq', 'yes'), when('egu_ring', 'eq', true))),
        condition('evr_any', 'Есть кому звонить?', branch('evr_yes', 'Да', all(when('data.evr_ring', 'gt', 0)), task('evr_call', role('manager'), 'звонит гостям, до которых не дошло напоминание: {{data.evr_ring}}. Они отмечены в базе «Гости мероприятий»: {{row.hpn_name}}, {{row.hpn_at}}', { n: 4, unit: 'hour', work: true })), branch('evr_no', 'Нет', null)),
      ],
    }),
  },
  waitlist: {
    name: 'Освободилось время', about: 'Кто-то отменил запись, и время не пропадает: его сразу предлагают тем, кто ждёт. Ждать некому? Никого не потревожат.', icon: 'clock', kind: 'visits', words: 'лист ожидания очередь отмена окно свободное время записать другого',
    hands: { desk: ['waiting_list'] },
    def: def({
      start: { kind: 'row', baseId: VISITS, on: 'change', filter: all(when('vi_status', 'eq', 'cancel')) }, title: 'Освободилось время',
      steps: [
        howMany('wtf_n', 'Сколько ждут', QUEUE, all(when('wtl_status', 'eq', 'wait'))),
        condition('wtf_need', 'Есть кому предложить?', branch('wtf_yes', 'Да', { match: 'all', items: [when('data.wtf_n', 'gt', 0), later] }), branch('wtf_no', 'Нет', null, end('wtf_quiet', 'Предлагать некому', 'ok'))),
        // Отмена успевает перенести время в поле «На какое время было», поэтому смотрим в оба.
        count('wtf_when', 'Какое время', 'datetime', 'if(empty({row.vi_at}); {row.vi_was}; {row.vi_at})'),
        task('wtf_call', role('desk'), 'предлагает освободившееся время {{data.wtf_when}} тем, кто в листе ожидания. Ждут: {{data.wtf_n}}', { n: 2, unit: 'hour', work: true }, [
          field('wtf_said', 'Чем закончилось', 'list', { ...must, options: [choice('yes', 'Записали', 'green'), choice('no', 'Никому не подошло', 'slate')] }), field('wtf_who', 'Кого записали', 'link', { linkBaseId: QUEUE, where: all(when('wtl_status', 'eq', 'wait')), showWhen: all(when('wtf_said', 'eq', 'yes')), requiredWhen: all(when('wtf_said', 'eq', 'yes')) }),
        ], { late: 'lead' }),
        condition('wtf_what', 'Записали?', branch('wtf_done', 'Да', all(when('data.wtf_said', 'eq', 'yes')), record('wtf_mark', 'update', QUEUE, 'ref:data.wtf_who', { wtl_status: val('done') })), branch('wtf_none', 'Нет', null)),
      ],
    }),
  },
}), fields, () => ({
  kinds: kinds('visits'), roles: roles('desk', 'master', 'manager'),
  bases: {
    clients: clientBase(fields.clients), price_list: serviceBase(fields.price_list), visits: visitBase(fields.visits), intake_forms: base('Анкеты', 'clipboard-check', 'Что клиенты рассказали до приёма', intakes),
    happenings: { ...base('Мероприятия', 'calendar', 'Куда и когда можно записаться', happenings), views: calendar('hpn_at') }, event_guests: { ...base('Гости мероприятий', 'users', 'Кто придёт и кто ждёт места', guests), views: board('egu_status') }, waiting_list: { ...base('Лист ожидания', 'clock', 'Кто хочет прийти, когда освободится время', queue), views: board('wtl_status') },
  },
}));
