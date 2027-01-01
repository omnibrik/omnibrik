// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Частный специалист. Самый маленький шаблон с записью на время и образец для остальных: базы, роли и процессы здесь общие, своего только счёт оплаченных встреч.
import type { FieldDef } from '@crm/shared/fields';
import { count, is, only, period, report } from '@crm/shared/report-samples';
import type { Step } from '@crm/shared/process';
import type { Block } from '@crm/shared/section';
import { all, branch, choice, condition, field, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { clientRecipes } from '../recipes/clients.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { visitRecipes, type VisitOptions } from '../recipes/visits.ts';
import {
  categories, client, clientBase, clients, INBOX, kinds, paymentBase, PAYMENTS, payments, REPORTS, roles, seen, service, serviceBase, services, visitBase, VISITS, visits, visitTime,
} from './common.ts';
import { CORE, keep, lead, look, role, run, views, work, type Builtin } from './kit.ts';

const mine = clients(
  client.last, client.booked, client.agree,
  field('pv_payer', 'Кто платит', 'text', { hint: 'Если платит другой человек, например родитель' }), field('pv_ask', 'С чем обратились', 'long', { personal: true, hint: 'Видно только вам, помощник этого не видит' }),
  field('pv_paid', 'Оплачено встреч', 'rollup', { linkBaseId: PAYMENTS, via: 'pm_client', op: 'sum', of: 'pv_count', where: all(when('pm_status', 'eq', 'paid')), hint: 'Складывается из базы «Оплаты»' }),
  field('pv_used', 'Проведено из оплаченных', 'rollup', { linkBaseId: VISITS, via: 'vi_client', op: 'count', where: all(when('pv_pack', 'eq', true)) }),
  field('pv_left', 'Осталось оплаченных встреч', 'formula', { resultType: 'number', expr: '{pv_paid} - {pv_used}' }),
);
const meetings = visits(
  visitTime({ hours: [{ days: [1, 2, 3, 4, 5], from: '10:00', to: '20:00' }, { days: [6], from: '10:00', to: '16:00' }] }),
  field('pv_note', 'О чём говорили', 'long', { personal: true }), field('pv_home', 'Что к следующему разу', 'long', { personal: true }), field('pv_pack', 'Из оплаченных заранее', 'bool', { hint: 'Ставит процесс «Визит закончен»' }),
);
const money = payments(field('pv_count', 'За сколько встреч', 'number', { hint: 'Если платят вперёд. Пусто: за одну, которая уже прошла' }));
const bases: Record<string, FieldDef[]> = { clients: mine, price_list: services(service.open), visits: meetings, payments: money };

const missed = all(when('bf_said', 'eq', 'missed'));
/** Встреча списана из оплаченных. Кончились: пора предложить следующие, пока клиент не ушёл с долгом. */
const pack = (n: string): Step[] => [
  record(`pv_mark${n}`, 'update', VISITS, 'source', { pv_pack: val(true) }),
  condition(`pv_over${n}`, 'Оплаченные встречи закончились?', branch(`pv_none${n}`, 'Да', all(when('row.vi_client.pv_left', 'lte', 0)), notify(`pv_tell${n}`, role('practitioner'), 'Это была последняя оплаченная встреча. Предложите клиенту оплатить следующие')), branch(`pv_some${n}`, 'Нет', null)),
];
const visiting: VisitOptions = {
  desk: 'helper', told: 'practitioner', master: false, quiet: true, again: false, closes: role('practitioner'), rule: 'Перенести или отменить встречу можно не позже чем за сутки',
  close: {
    paid: [choice('before', 'Из оплаченных заранее', 'blue')], set: { pv_note: ref('data.pv_said'), pv_home: ref('data.pv_task') },
    form: [
      field('pv_burn', 'Списать одну оплаченную встречу', 'bool', { showWhen: missed, hint: 'По вашему правилу отмены' }),
      field('pv_said', 'О чём говорили', 'long', { personal: true, showWhen: all(when('bf_said', 'eq', 'came')) }), field('pv_task', 'Что к следующему разу', 'long', { personal: true, showWhen: all(when('bf_said', 'eq', 'came')) }),
    ],
    came: [
      condition('pv_before', 'Оплачено заранее?', branch('pv_yes', 'Да', all(when('data.bf_paid', 'eq', 'before')), ...pack('1')), branch('pv_no', 'Нет', null)),
    ],
    missed: [condition('pv_cut', 'Списать встречу?', branch('pv_cut_yes', 'Да', all(when('data.pv_burn', 'eq', true)), ...pack('2')), branch('pv_cut_no', 'Нет', null))],
  },
};
/** Рядом салон или клиника: приход и оплату отмечает ресепшен, а заметки о встрече спрашивают отдельно и только у вас. */
const beside: VisitOptions = {
  ...visiting, master: true, closes: undefined,
  close: {
    ...visiting.close, set: {}, form: visiting.close!.form!.slice(0, 1),
    came: [
      ...visiting.close!.came!,
      task('pv_talk', { kind: 'ref', ref: 'row.vi_master', otherwise: { kind: 'role', roleId: 'roles.practitioner', team: 'any' } }, 'записывает, о чём говорили: {{row.vi_at}}', workdays(1), [field('pv_said', 'О чём говорили', 'long', { personal: true }), field('pv_task', 'Что к следующему разу', 'long', { personal: true })]),
      record('pv_save', 'update', VISITS, 'source', { pv_note: ref('data.pv_said'), pv_home: ref('data.pv_task') }),
    ],
  },
};
const flows = () => ({
  ...tuned(visitRecipes(visiting), bases, 'visit_link', 'visit_desk', 'visit_remind', 'visit_close', 'visit_cancel'),
  ...tuned(moneyRecipes({ asks: 'helper', boss: 'practitioner' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
  ...tuned(clientRecipes({ asks: 'practitioner', after: 21, next: false, booked: true, quiet: true, text: 'Здравствуйте! Мы давно не встречались. Если хотите продолжить, ответьте на это сообщение, и мы подберём время.' }), bases, 'client_back'),
});

const today = (width: Block['width']): Block => ({ id: 'today', kind: 'base', width, title: 'Встречи', baseId: VISITS, view: 'calendar', calendar: 'day', processId: 'processes.visit_desk', field: 'vi_at', columns: ['vi_name', 'vi_service', 'vi_status'], filter: only(is('vi_status', 'ne', 'cancel')) });
const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const start: Block = { id: 'start', kind: 'start', width: 'half', title: 'Записать', processIds: ['processes.visit_desk'] };

export const soloPractice: Builtin = {
  id: 'solo_practice', icon: 'calendar', name: 'Частный специалист: психолог, репетитор, тренер',
  about: 'Для того, кто принимает один. Клиенты записываются по ссылке, получают напоминание, а вы видите встречи недели, кто заплатил вперёд, кто должен и кто пропал. Помощник заметок и доходов не видит.',
  group: 'solo', words: 'частная практика встречи сессии консультации психотерапевт учитель тьютор наставник диетолог на дому запись клиентов онлайн-запись', fits: ['Психолог и коуч', 'Репетитор и логопед', 'Персональный тренер', 'Нутрициолог', 'Частный консультант', 'Преподаватель музыки'],
  lacks: 'Рассчитано на одного, кто принимает. Групп и абонементов на срок здесь нет, заметки не заменяют официальную документацию, а оплату и возврат денег вы отмечаете сами: чеков и приёма карт нет.', later: ['mail', 'telegram', 'site'], visits: { who: 'practitioner', whose: 'К специалисту', options: visiting, beside, bases },
  examples: {
    price_list: [
      { sv_name: 'Первая встреча', sv_minutes: 60, sv_about: 'Знакомимся и решаем, с чего начать', sv_open: true }, { sv_name: 'Индивидуальное занятие', sv_minutes: 60, sv_open: true },
      { sv_name: 'Консультация', sv_minutes: 50, sv_open: true }, { sv_name: 'Короткая встреча', sv_minutes: 30, sv_about: 'Вопрос между занятиями', sv_open: true },
    ],
  },
  parts() {
    const v = views({
      reports: seen(['practitioner'], 'paid', 'debts', 'visits'),
      sections: [
        {
          name: 'Моя практика', icon: 'calendar', roles: ['practitioner'],
          blocks: [
            text('begin', '# С чего начать\n- **Услуги.** В базе «Услуги» впишите, на что к вам записываются, сколько это длится и стоит. Уберите отметку «Показывать клиентам», если по ссылке записываться нельзя.\n- **Часы.** Записаться можно по будням с 10:00 до 20:00 и в субботу до 16:00. Поменять: база «Записи», поле «Время».\n- **Ссылка для клиентов.** Откройте процесс «Запись по ссылке», шаг «Старт», и поставьте ссылку в профиль соцсети или отправьте её клиенту.\n- **Платят вперёд?** Ниже есть форма «Принять оплату»: впишите, за сколько встреч, и система сама посчитает, сколько осталось.\n- **Помощника нет?** Ничего делать не нужно: все задачи придут вам.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks, start, today('full'),
            { id: 'pay', kind: 'form', width: 'half', title: 'Принять оплату', baseId: PAYMENTS, fields: ['pm_client', 'pm_what', 'pm_sum', 'pv_count', 'pm_status', 'pm_until'] }, show('debts', 'half', 'Кто должен', REPORTS.debts.config),
            show('income', 'half', 'Пришло за месяц', report('base', PAYMENTS, { view: 'number', compare: 'prev', period: period('month', 'pm_paid'), filter: only(is('pm_status', 'eq', 'paid')), measures: [{ id: 'sum', name: 'Пришло', fn: 'sum', field: 'pm_sum' }] })),
            show('held', 'half', 'Проведено за месяц', report('base', VISITS, { view: 'number', compare: 'prev', period: period('month', 'vi_at'), filter: only(is('vi_status', 'eq', 'came')), measures: [count('n', 'Встреч')] })),
          ],
        },
        { name: 'Запись клиентов', icon: 'calendar', roles: ['helper'], blocks: [tasks, start, today('full')] },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('visits', 'clients', 'payments'),
      roles: { practitioner: { name: 'Частный специалист', color: 'violet', about: 'Принимает клиентов, ведёт заметки и видит деньги' }, ...roles('helper') },
      bases: {
        ...CORE.bases, clients: clientBase(mine, 'С кем вы работаете, сколько встреч оплачено и когда была последняя'), price_list: serviceBase(bases.price_list, 'На что можно записаться и сколько это длится'),
        visits: visitBase(meetings, 'Встречи с клиентами: когда, на что и как прошли'), payments: paymentBase(money),
      },
      inbox: INBOX, processes: flows(),
      rights: {
        practitioner: {
          ...v.rights('practitioner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'reports', 'personal'],
          bases: { clients: keep, price_list: keep, visits: keep, payments: keep, staff: look }, kinds: { visits: lead, clients: lead, payments: lead },
        },
        // Комментарий к записи пишет сам клиент, и там бывает личное.
        helper: { ...v.rights('helper'), inbox: 'all', bases: { clients: work, price_list: look, visits: { ...work, hidden: ['vi_note'], readonly: ['vi_closed'] } }, kinds: { visits: run('own') } },
      },
    };
  },
};
