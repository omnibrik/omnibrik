// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, ProcessDef, Step } from '@crm/shared/process';
import { all, any, back, branch, choice, condition, field, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { clientBase, clients, def, kinds, paymentBase, PAYMENTS, payments, roles } from '../templates/common.ts';
import { base, role, share } from '../templates/kit.ts';
import { book } from './book.ts';
import { leadBase, LEADS, leads } from './sales.ts';
import { board, howMany } from './steps.ts';

const CHECKS = 'bases.day_checks';
const checks: FieldDef[] = [
  field('dch_name', 'Что проверяли', 'text', must), field('dch_day', 'День', 'date'), field('dch_who', 'Кто проверял', 'user'), field('dch_ok', 'Всё в порядке', 'bool'), field('dch_wrong', 'Что не так', 'long'), field('dch_cash', 'Денег в кассе', 'money'),
];
const INCIDENTS = 'bases.incidents';
const incidents: FieldDef[] = [
  field('inc_what', 'Что случилось', 'text', must), field('inc_where', 'Где', 'text'), field('inc_at', 'Когда', 'datetime'), field('inc_hurt', 'Есть пострадавшие', 'bool'), field('inc_did', 'Что сделали сразу', 'long'), field('inc_why', 'Почему случилось', 'long'), field('inc_change', 'Что меняем', 'long'),
  field('inc_status', 'Статус', 'list', { initial: { value: 'new' }, options: [choice('new', 'Разбираемся', 'red'), choice('watch', 'Проверяем, помогло ли', 'gold'), choice('done', 'Закрыто', 'green')] }), field('inc_file', 'Фото', 'file'),
];
const JOBS = 'bases.jobs';
const jobs: FieldDef[] = [
  field('jbs_name', 'Работа', 'text', must), field('jbs_who', 'Кто сделал', 'user'), field('jbs_status', 'Статус', 'list', { initial: { value: 'work' }, options: [choice('work', 'В работе', 'blue'), choice('done', 'Готово', 'green')] }),
  field('jbs_mark', 'Проверка', 'list', { options: [choice('good', 'Хорошо', 'green'), choice('bad', 'Исправляют', 'red'), choice('fixed', 'Исправлено', 'gold')] }), field('jbs_note', 'Замечание', 'long'),
];
const fields = { clients: clients(), leads, payments: payments(), day_checks: checks, incidents, jobs };

/** Чек-лист: пункты отмечают «Да», а если хоть один не отмечен, пишут, что не так. after: что сделать тогда. */
const checklist = (id: string, name: string, action: string, time: string, points: string[], cash: boolean, after: Step): ProcessDef => {
  const items = points.map((p, i) => field(`${id}_p${i + 1}`, p, 'bool'));
  const odd = any(...items.map((f) => when(f.id, 'ne', true)));
  return def({
    start: { kind: 'schedule', every: 'day', day: 1, time, workdays: true }, title: `${name}, {{today}}`,
    steps: [
      // Сначала тот, кто сейчас на смене. Смен не ведёте или там никого нет, и задачу увидит вся роль.
      task(`${id}_do`, { kind: 'role', roleId: 'roles.desk', team: 'any', shift: 'usual' }, action, { n: 1, unit: 'hour' }, [...items, ...(cash ? [field(`${id}_cash`, 'Денег в кассе', 'money', must)] : []), field(`${id}_wrong`, 'Что не так', 'long', { showWhen: odd, requiredWhen: odd })], { late: 'lead' }),
      record(`${id}_card`, 'create', CHECKS, 'source', { dch_name: val(name), dch_day: ref('today'), dch_who: ref(`step.${id}_do.@by`), dch_ok: { expr: `пусто({data.${id}_wrong})` }, dch_wrong: ref(`data.${id}_wrong`), ...(cash ? { dch_cash: ref(`data.${id}_cash`) } : {}) }),
      condition(`${id}_all`, 'Всё в порядке?', branch(`${id}_odd`, 'Нет', any(...items.map((f) => when(`data.${f.id}`, 'ne', true))), after), branch(`${id}_fine`, 'Да', null)),
    ],
  });
};
/** Исправляет тот, кто делал. Его уволили или не вписали: решает управляющий. */
const worker: Executor = { kind: 'ref', ref: 'row.jbs_who', otherwise: { kind: 'role', roleId: 'roles.owner', team: 'any' } };
const isBad = all(when('spc_said', 'eq', 'bad'));

export const quality = book('quality', () => ({
  day_open: {
    name: 'Чек-лист открытия', about: 'Точка открывается одинаково, кто бы ни работал. Что-то не готово? Управляющий узнаёт сразу, а не от клиентов.', icon: 'clipboard-check', kind: 'quality', words: 'открытие смены утро проверка перед открытием магазин кафе салон чек лист уборка',
    asks: { time: { name: 'Во сколько проверять', hint: 'Лучше за полчаса до открытия', kind: 'time', at: 'start.time' } },
    def: checklist('dop', 'Открытие', 'проверяет, всё ли готово к открытию', '08:30', ['Чисто, свет и техника включены', 'Касса и связь работают', 'Товар и материалы на месте', 'Все, кто сегодня работает, пришли'], false, notify('dop_tell', role('owner'), 'К открытию готово не всё: {{data.dop_wrong}}')),
  },
  day_close: {
    name: 'Чек-лист закрытия', about: 'Ничего не забыли выключить и закрыть, а касса посчитана. Не сошлось? Утром это уже разбирает управляющий.', icon: 'lock', kind: 'quality', words: 'закрытие смены вечер касса пересчитать выручка сигнализация чек лист уборка',
    asks: { time: { name: 'Во сколько закрываетесь', kind: 'time', at: 'start.time' } },
    def: checklist('dcl', 'Закрытие', 'закрывает день', '20:00', ['Касса сошлась', 'Убрано, мусор вынесен', 'Вода, свет и техника выключены', 'Окна и двери закрыты, сигнализация включена'], true, task('dcl_fix', role('owner'), 'разбирается после закрытия: {{data.dcl_wrong}}', workdays(1), [field('dcl_done', 'Чем закончилось', 'long', must)], { late: 'lead' })),
  },
  morning: {
    name: 'Утренняя сводка', about: 'Главное одним сообщением: сколько заявок ждут ответа, какие деньги придут на неделе и кто просрочил.', icon: 'chart-column', kind: 'quality', words: 'отчёт каждый день цифры показатели руководителю дайджест итоги сводка',
    asks: { time: { name: 'Во сколько присылать', kind: 'time', at: 'start.time' } },
    def: def({
      start: { kind: 'schedule', every: 'day', day: 1, time: '09:00', workdays: true }, title: 'Сводка на {{today}}',
      steps: [
        howMany('mrn_new', 'Заявок без ответа', LEADS, all(when('ld_status', 'eq', 'new'))),
        howMany('mrn_talk', 'Заявок в работе', LEADS, all(when('ld_status', 'eq', 'talk'))),
        { id: 'mrn_wait_step', kind: 'total', baseId: PAYMENTS, filter: all(when('pm_status', 'eq', 'wait'), when('pm_until', 'soon', 7)), op: 'sum', of: 'pm_sum', field: field('mrn_wait', 'Ждём за неделю', 'money') },
        howMany('mrn_late', 'Просроченных оплат', PAYMENTS, all(when('pm_status', 'in', ['wait', 'late']), when('pm_until', 'lt', { ref: 'today' }))),
        { id: 'mrn_debt_step', kind: 'total', baseId: PAYMENTS, filter: all(when('pm_status', 'in', ['wait', 'late']), when('pm_until', 'lt', { ref: 'today' })), op: 'sum', of: 'pm_sum', field: field('mrn_debt', 'Просрочено на сумму', 'money') },
        notify('mrn_tell', role('owner'), 'Доброе утро! Заявок без ответа: {{data.mrn_new}}, в работе: {{data.mrn_talk}}. За неделю ждём оплат на {{data.mrn_wait}}. Просрочено оплат: {{data.mrn_late}} на {{data.mrn_debt}}'),
      ],
    }),
  },
  incident: {
    name: 'Происшествие', about: 'Травму, поломку или утечку не замолчат: управляющий узнаёт сразу, причину находят, а позже проверяют, не повторилось ли.', icon: 'shield', kind: 'quality', every: true, words: 'авария травма инцидент поломка чп несчастный случай пожар кража безопасность',
    asks: { days: { name: 'Через сколько дней проверить, не повторилось ли', at: 'inr_wait.due.n', min: 1, max: 365 } },
    def: def({
      title: 'Происшествие: {{data.inr_what}}', form: [field('inr_what', 'Что случилось', 'text', must), field('inr_where', 'Где', 'text', must), field('inr_at', 'Когда', 'datetime', { ...must, default: ref('now') }), field('inr_hurt', 'Есть пострадавшие', 'bool'), field('inr_file', 'Фото', 'file')],
      steps: [
        record('inr_card', 'create', INCIDENTS, 'source', { inc_what: ref('data.inr_what'), inc_where: ref('data.inr_where'), inc_at: ref('data.inr_at'), inc_hurt: ref('data.inr_hurt'), inc_file: ref('data.inr_file'), inc_status: val('new') }),
        condition('inr_who', 'Есть пострадавшие?', branch('inr_yes', 'Да', all(when('data.inr_hurt', 'eq', true)), notify('inr_alarm', role('owner'), 'СРОЧНО, есть пострадавшие: {{data.inr_what}}, {{data.inr_where}}')), branch('inr_no', 'Нет', null)),
        task('inr_first', role('manager'), 'записывает, что сделали сразу: {{data.inr_what}}, {{data.inr_where}}', { n: 4, unit: 'hour', work: true }, [field('inr_did', 'Что сделали', 'long', must)], { late: 'lead' }),
        record('inr_save', 'update', INCIDENTS, 'step:inr_card', { inc_did: ref('data.inr_did') }),
        task('inr_think', role('owner'), 'находит причину и решает, что изменить: {{data.inr_what}}', workdays(3), [field('inr_why', 'Почему случилось', 'long', must), field('inr_change', 'Что меняем, чтобы не повторилось', 'long', must), field('inr_doer', 'Кто это сделает', 'user', must), field('inr_until', 'К какому дню', 'date', must)], { late: 'lead' }),
        record('inr_plan', 'update', INCIDENTS, 'step:inr_card', { inc_why: ref('data.inr_why'), inc_change: ref('data.inr_change'), inc_status: val('watch') }),
        { ...task('inr_do', { kind: 'ref', ref: 'data.inr_doer' }, 'делает, чтобы не повторилось: {{data.inr_change}}', workdays(3), [field('inr_done', 'Что сделано', 'long', must)], { late: 'lead' }), due: { ref: 'data.inr_until' } },
        { id: 'inr_wait', kind: 'wait', mode: 'time', due: { n: 30, unit: 'day' }, until: null, filter: all() },
        task('inr_check', role('owner'), 'проверяет, не повторилось ли: {{data.inr_what}}', workdays(2), [field('inr_again', 'Повторилось?', 'list', { ...must, options: [choice('no', 'Нет', 'green'), choice('yes', 'Да', 'red')] })]),
        condition('inr_how', 'Повторилось?', branch('inr_more', 'Да', all(when('data.inr_again', 'eq', 'yes')), back('inr_back', 'inr_think')), branch('inr_fine', 'Нет', null)),
        record('inr_close', 'update', INCIDENTS, 'step:inr_card', { inc_status: val('done') }),
      ],
    }),
  },
  spot_check: {
    name: 'Выборочная проверка', about: 'Проверяете часть работ, а стараются во всех: какая попадёт на проверку, заранее не знает никто. Замечание исправляет тот, кто делал.', icon: 'search', kind: 'quality', words: 'качество контроль аудит проверить работу случайная брак замечания приёмка',
    asks: { share: { name: 'Сколько работ из ста проверять', at: share('spc_lot'), min: 1, max: 100 } },
    def: def({
      start: { kind: 'row', baseId: JOBS, on: 'change', filter: all(when('jbs_status', 'eq', 'done'), when('jbs_mark', 'empty')) }, title: 'Проверка: {{row.jbs_name}}',
      steps: [
        condition('spc_lot', 'Проверяем эту работу?',
          { ...branch('spc_yes', 'Да', all(),
            task('spc_look', role('owner'), 'проверяет работу: {{row.jbs_name}}', workdays(1), [field('spc_said', 'Как сделано', 'list', { ...must, options: [choice('good', 'Хорошо', 'green'), choice('bad', 'Нужно исправить', 'red')] }), field('spc_note', 'Что исправить', 'long', { showWhen: isBad, requiredWhen: isBad }), field('spc_photo', 'Фото', 'file')]),
            condition('spc_what', 'Как сделано?',
              branch('spc_bad', 'Нужно исправить', all(when('data.spc_said', 'eq', 'bad')),
                record('spc_mark', 'update', JOBS, 'source', { jbs_mark: val('bad'), jbs_note: ref('data.spc_note') }), task('spc_fix', worker, 'исправляет: {{row.jbs_name}}. {{data.spc_note}}', workdays(1), [field('spc_done', 'Что исправлено', 'text', must)], { late: 'lead' }),
                back('spc_again', 'spc_look')),
              branch('spc_good', 'Хорошо', null)),
            condition('spc_was', 'Исправляли?', branch('spc_fixed', 'Да', all(when('row.jbs_mark', 'eq', 'bad')), record('spc_save1', 'update', JOBS, 'source', { jbs_mark: val('fixed') })), branch('spc_first', 'Нет', null, record('spc_save2', 'update', JOBS, 'source', { jbs_mark: val('good') })))), share: val(20) },
          branch('spc_no', 'Нет', null)),
      ],
    }),
  },
}), fields, () => ({
  kinds: kinds('quality'), roles: roles('owner', 'manager', 'desk'),
  bases: {
    clients: clientBase(fields.clients), leads: leadBase(), payments: paymentBase(fields.payments), day_checks: base('Чек-листы', 'clipboard-check', 'Кто и как открыл и закрыл день', checks),
    incidents: { ...base('Происшествия', 'shield', 'Что случилось и что вы изменили', incidents), views: board('inc_status') }, jobs: { ...base('Работы', 'list-checks', 'Что сделано и как проверено', jobs), views: board('jbs_status') },
  },
}));
