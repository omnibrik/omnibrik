// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Ремонт, отделка, строительная бригада: объект от заявки до последнего этапа. Прораб видит свои объекты без сумм, доп. работы начинаются после согласия заказчика.
import type { FieldDef } from '@crm/shared/fields';
import type { Operand, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { newSlot } from '@crm/shared/slots';
import { all, any, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { anew, arrange, bill, dropPay, offer, onlyFor, orderByHand, orderByLink, REFUSED, selfRow, someone, spendFix, spendOn, type NewOrder } from '../recipes/orders.ts';
import { board, calendar, hiddenFrom, howMany, tell, unless, weekly } from '../recipes/steps.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, PAYMENTS, payments, roles, seen } from './common.ts';
import { owe } from './front.ts';
import { base, CORE, keep, lead, look, process, run, views, work, type Builtin } from './kit.ts';

const OBJECTS = 'bases.repair_objects';
const STAGES = 'bases.repair_stages';
const PLAN = 'bases.repair_plan';
const objects: FieldDef[] = [
  field('rob_name', 'Адрес объекта', 'text', { ...must, hint: 'Так объект называют в задачах и в сообщениях' }), field('rob_client', 'Заказчик', 'link', { linkBaseId: CLIENTS }), field('rob_phone', 'Телефон на объекте', 'phone'),
  field('rob_status', 'Статус', 'list', {
    initial: { value: 'visit' },
    options: [
      choice('visit', 'Замер', 'slate'), choice('count', 'Готовим смету', 'violet'), choice('sent', 'Ждём ответа', 'gold'), choice('sign', 'Договор', 'teal'), choice('work', 'В работе', 'blue'), choice('pause', 'Пауза', 'orange'),
      choice('done', 'Сдан', 'green'), choice('lost', 'Отказ', 'red'),
    ],
  }),
  field('rob_manager', 'Кто ведёт', 'user'), field('rob_foreman', 'Прораб', 'user', { owner: true, hint: 'Он видит объект и отвечает за этапы. До договора здесь тот, кто едет на замер' }),
  field('rob_measure', 'Замер', 'datetime', { slot: { ...newSlot(), by: 'rob_foreman', step: 30, hours: [{ days: [1, 2, 3, 4, 5, 6], from: '08:00', to: '20:00' }], ahead: 90 } }),
  field('rob_need', 'Что сделать и что учесть', 'long'), field('rob_photos', 'Фото и план до начала', 'file'),
  field('rob_sum', 'Сумма договора', 'money'), field('rob_extra', 'Доп. работы', 'rollup', { linkBaseId: STAGES, via: 'rst_object', op: 'sum', of: 'rst_sum', where: all(when('rst_extra', 'eq', true), when('rst_status', 'ne', 'off')) }),
  field('rob_total', 'Всего с заказчика', 'formula', { resultType: 'money', expr: '{rob_sum} + {rob_extra}' }),
  field('rob_paid', 'Оплачено', 'rollup', { linkBaseId: PAYMENTS, via: 'rob_pay', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')) }), field('rob_left', 'Осталось получить', 'formula', { resultType: 'money', expr: '{rob_total} - {rob_paid}' }),
  field('rob_plan', 'Плановые расходы', 'money', { hint: 'Материалы и работа. Потратят больше: управляющий узнает сразу' }), field('rob_spent', 'Потрачено', 'money', { hint: 'Складывает процесс «Расход по объекту». Сами не меняйте' }),
  field('rob_profit', 'Остаётся после расходов', 'formula', { resultType: 'money', expr: '{rob_total} - {rob_spent}' }), field('rob_start', 'Начало', 'date'), field('rob_until', 'Сдать до', 'date'),
  field('rob_offer', 'Смета', 'file'), field('rob_contract', 'Договор', 'file'), field('rob_why', 'Почему отказались', 'list', { options: REFUSED, showWhen: all(when('rob_status', 'eq', 'lost')) }),
];
const stages: FieldDef[] = [
  field('rst_name', 'Этап', 'text', must), field('rst_object', 'Объект ремонта', 'link', { ...must, linkBaseId: OBJECTS }), field('rst_who', 'Кто отвечает', 'user', { owner: true }), field('rst_until', 'Закончить до', 'date', { hint: 'В этот день прораба спросят, готово ли' }),
  field('rst_status', 'Статус', 'list', {
    initial: { value: 'plan' },
    options: [choice('plan', 'Не начат', 'slate'), choice('work', 'Идёт', 'blue'), choice('wait', 'Ждём материал', 'gold'), choice('ready', 'Готов к приёмке', 'violet'), choice('done', 'Принят', 'green'), choice('off', 'Не нужен', 'brown')],
  }),
  field('rst_sum', 'Оплата за этап', 'money', { hint: 'Когда этап примут, счёт появится сам' }), field('rst_photo', 'Фото', 'file'), field('rst_note', 'Замечания заказчика', 'long'), field('rst_extra', 'Доп. работа', 'bool', { hint: 'Ставит процесс, когда заказчик согласился' }),
  field('rst_billed', 'Счёт выставлен', 'bool', { hint: 'Ставит процесс: второго счёта за этот этап не будет' }),
];
const plan: FieldDef[] = [field('rpl_name', 'Этап', 'text', must), field('rpl_day', 'К какому дню готов', 'number', { ...must, hint: 'Считая от начала работ: 10 значит на десятый день' })];
const bases: Record<string, FieldDef[]> = {
  clients: clients(client.address, client.from), repair_objects: objects, repair_stages: stages, repair_plan: plan, payments: payments(field('rob_pay', 'Объект ремонта', 'link', { linkBaseId: OBJECTS })),
};

/** Кто ведёт объект, а пока никто, любой менеджер. */
const his = someone('row.rob_manager', 'manager');
const boss = someone('row.rst_object.rob_manager', 'manager');
const foreman = someone('row.rst_who', 'foreman');
const stage = (id: string, status: string, more: Record<string, Operand> = {}) => record(id, 'update', STAGES, 'source', { rst_status: val(status), ...more });
const intake = (id: string, manager?: Operand): NewOrder => ({
  base: OBJECTS, title: '', ask: [field(`${id}_place`, 'Адрес объекта', 'text', must), field(`${id}_need`, 'Что нужно сделать', 'long', { hint: 'Например, ванная под ключ, 5 метров' })],
  set: ({ client, phone }) => ({ rob_name: ref(`data.${id}_place`), rob_client: ref(client), rob_phone: ref(phone), rob_need: ref(`data.${id}_need`), rob_status: val('visit'), ...(manager ? { rob_manager: manager } : {}) }),
});
/** Заказчик согласен: договор, предоплата, прораб и этапы по списку. */
const contract: Step[] = [
  record('rdl_agreed', 'update', OBJECTS, 'source', { rob_status: val('sign') }),
  task('rdl_sign', his, 'подписывает договор: {{row.rob_name}}', workdays(3), [
    field('rdl_foreman', 'Прораб', 'user', { ...must, default: ref('row.rob_foreman') }), field('rdl_start', 'Начинаем', 'date', must), field('rdl_until', 'Сдать до', 'date', must),
    field('rdl_prepay', 'Предоплата', 'money', { hint: 'Пусто, если её нет' }), field('rdl_plan', 'Плановые расходы', 'money', { hint: 'Материалы и работа, чтобы вовремя заметить перерасход' }), field('rdl_doc', 'Договор', 'file'),
    field('rdl_stages', 'Составить этапы по типовому списку', 'bool', { default: val(true), hint: 'Список лежит в базе «Типовые этапы», его можно поправить' }),
  ], { late: 'lead' }),
  record('rdl_open', 'update', OBJECTS, 'source', {
    rob_status: val('work'), rob_foreman: ref('data.rdl_foreman'), rob_start: ref('data.rdl_start'), rob_until: ref('data.rdl_until'), rob_plan: ref('data.rdl_plan'), rob_contract: ref('data.rdl_doc'),
  }),
  condition('rdl_money', 'Есть предоплата?',
    branch('rdl_money_yes', 'Да', all(when('data.rdl_prepay', 'gt', 0)), bill('rdl_bill', { what: { expr: 'текст("Предоплата: "; {row.rob_name})' }, client: 'row.rob_client', sum: 'data.rdl_prepay', more: { rob_pay: ref('step.rdl_open.rowId') } })),
    branch('rdl_money_no', 'Нет', null)),
  condition('rdl_list', 'Составить этапы?',
    branch('rdl_list_yes', 'Да', all(when('data.rdl_stages', 'eq', true)),
      {
        id: 'rdl_each', kind: 'each', title: 'Этапы по типовому списку', baseId: PLAN, filter: all(when('rpl_day', 'filled')), order: 'rpl_day', limit: 50, sum: null,
        branches: [branch('rdl_one', 'Каждый этап', null, record('rdl_stage', 'create', STAGES, 'source', {
          rst_name: ref('step.rdl_each.rpl_name'), rst_object: ref('step.rdl_open.rowId'), rst_who: ref('data.rdl_foreman'), rst_until: { expr: 'плюсдней({data.rdl_start}; {step.rdl_each.rpl_day})' }, rst_status: val('plan'),
        }))],
      }),
    branch('rdl_list_no', 'Нет', null)),
  notify('rdl_news', { kind: 'ref', ref: 'data.rdl_foreman' }, 'Новый объект: {{row.rob_name}}. Начинаем {{data.rdl_start}}, сдать до {{data.rdl_until}}'),
  task('rdl_sums', his, 'проверяет этапы и вписывает оплату за каждый: {{row.rob_name}}', workdays(2)),
];
/** По каким объектам тратят и где это складывается. */
const spent = { base: OBJECTS, label: 'Объект ремонта', where: all(when('rob_status', 'in', ['sign', 'work', 'pause', 'done'])), total: 'rob_spent', boss: 'owner' };
const link = intake('rln');
const hand = intake('rnw', ref('req.starter'));
const flows = () => ({
  repair_link: process({
    group: null, name: 'Заявка на ремонт', about: 'Клиент оставляет адрес и телефон по ссылке, и объект сразу появляется на доске. Ответить нужно за рабочий час.', icon: 'inbox', kind: 'sales', def: orderByLink('rln', { ...link, title: 'Заявка на ремонт: {{data.rln_place}}' }),
  }, bases),
  repair_new: process({
    group: null, name: 'Новый объект', about: 'Позвонили или написали: впишите телефон и адрес, а система проведёт объект от замера до договора. Постоянный клиент второй раз не заводится.', icon: 'house', kind: 'sales', def: orderByHand('rnw', { ...hand, title: 'Новый объект: {{data.rnw_place}}' }),
  }, bases),
  repair_deal: process({
    group: 'sales', gain: 'Ни одна смета не остаётся без ответа: система ведёт объект от звонка до договора и сама составляет этапы.',
    name: 'Замер, смета, договор', about: 'Начинается сам, когда появился объект. Менеджер договаривается о замере, отправляет смету и звонит, пока заказчик не ответит. После договора этапы встают в план сами.', icon: 'clipboard-check', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: OBJECTS, on: 'create', filter: all(when('rob_status', 'eq', 'visit')) }, title: 'Объект: {{row.rob_name}}',
      steps: [unless('rdl_alive', 'Заказчик отказался', all(when('rob_status', 'eq', 'lost')), [
        ...arrange('rdl', {
          base: OBJECTS, who: 'rob_foreman', at: 'rob_measure', desk: his, client: 'row.rob_client', action: 'договаривается о замере: {{row.rob_name}}, {{row.rob_phone}}. {{row.rob_need}}', go: 'Договорились о замере', when: 'Когда замер',
          set: { rob_manager: ref('step.rdl_ask.@by') }, lost: (why) => ({ rob_status: val('lost'), rob_why: why }), news: 'Вам замер {{data.rdl_at}}: {{row.rob_name}}',
          remind: 'Здравствуйте! Напоминаем: приедем на замер {{row.rob_measure}}, {{row.rob_name}}. Если планы изменились, ответьте на это сообщение.', call: 'напоминает заказчику о замере: {{row.rob_name}}, {{row.rob_measure}}, {{row.rob_phone}}',
          more: [{ id: 'skip', label: 'Замер не нужен, размеры есть', color: 'teal', set: { rob_manager: ref('step.rdl_ask.@by') } }],
        }),
        condition('rdl_visit', 'Едем на замер?', branch('rdl_visit_no', 'Нет', all(when('data.rdl_said', 'eq', 'skip'))), branch('rdl_visit_yes', 'Да', null,
          task('rdl_measure', someone('row.rob_foreman', 'foreman'), 'едет на замер: {{row.rob_name}}, {{row.rob_measure}}, {{row.rob_phone}}', workdays(1), [
            field('rdl_done', 'Как прошёл замер', 'list', { ...must, options: [choice('ok', 'Замер сделан', 'green'), choice('move', 'Не получилось, договориться снова', 'gold')] }),
            field('rdl_need', 'Размеры и что учесть', 'long', { ...onlyFor('rdl_done', 'ok'), default: ref('row.rob_need') }), field('rdl_photos', 'Фото и план', 'file', { showWhen: all(when('rdl_done', 'eq', 'ok')) }),
          ], { late: 'lead', due: { ref: 'data.rdl_late' }, view: ['row.rob_need'] }),
          condition('rdl_seen', 'Замер сделан?',
            branch('rdl_seen_no', 'Нет', all(when('data.rdl_done', 'eq', 'move')), ...anew('rdl', 'move', { base: OBJECTS, at: 'rob_measure' })),
            branch('rdl_seen_yes', 'Да', null, record('rdl_look_card', 'update', OBJECTS, 'source', { rob_need: ref('data.rdl_need'), rob_photos: ref('data.rdl_photos') }))))),
        ...offer('rof', {
          base: OBJECTS, desk: his, client: 'row.rob_client', status: 'rob_status', sum: 'rob_sum', file: 'rob_offer', why: 'rob_why', form: ['Сумма по смете', 'Смета'], due: workdays(3), action: 'готовит смету: {{row.rob_name}}. {{row.rob_need}}',
          text: 'Здравствуйте! Смета по объекту «{{row.rob_name}}» готова: {{data.rof_sum}}. Посмотрите, пожалуйста, и напишите, что решили. Ответим на любые вопросы.', send: 'отправляет смету заказчику: {{row.rob_name}}, {{row.rob_phone}}',
          ask: 'узнаёт, что решил заказчик: {{row.rob_name}}, {{row.rob_phone}}', agreed: contract,
        }),
      ], { then: [end('rdl_over', 'Заказчик отказался')] })],
    }),
  }, bases),
  repair_off: process({
    group: null, name: 'Заказчик отказался', about: 'Поставили «Отказ», в том числе после договора: прораб узнаёт об этом сразу, этапы и неоплаченные счета снимаются. Деньги уже взяли? Менеджер решает, сколько вернуть.', icon: 'circle-x', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: OBJECTS, on: 'change', filter: all(when('rob_status', 'eq', 'lost')) }, title: 'Отказ: {{row.rob_name}}',
      steps: [
        selfRow('rff_self', OBJECTS), { ...record('rff_stages', 'update', STAGES, 'filter', { rst_status: val('off') }), filter: all(when('rst_object', 'has', { ref: 'step.rff_self.rowId' }), when('rst_status', 'in', ['plan', 'work', 'wait', 'ready'])) } as Step,
        condition('rff_told', 'Прораб ждёт этот объект?',
          branch('rff_trip', 'Да, на замер', all(when('row.rob_foreman', 'filled'), when('row.rob_measure', 'gte', { ref: 'today' })), notify('rff_news', { kind: 'ref', ref: 'row.rob_foreman' }, 'Замер отменили: {{row.rob_name}}, {{row.rob_measure}}'), record('rff_free', 'update', OBJECTS, 'source', { rob_measure: CLEAR })),
          branch('rff_job', 'Да, в работе', all(when('row.rob_foreman', 'filled'), when('row.rob_start', 'filled')), notify('rff_halt', { kind: 'ref', ref: 'row.rob_foreman' }, 'Дальше не делаем, заказчик отказался: {{row.rob_name}}')),
          branch('rff_none', 'Нет', null)),
        ...dropPay('rff', { order: 'step.rff_self.rowId', link: 'rob_pay', who: his, ask: 'решает, вернуть ли деньги заказчику: {{row.rob_name}}, заплатили {{data.rff_paid}}', comment: 'Возврат: {{row.rob_name}}' }),
      ],
    }),
  }, bases),
  stage_due: process({
    group: 'quality', gain: 'О задержке вы узнаете в день срока, а заказчик от вас, а не сам.',
    name: 'Срок этапа', about: 'В день, когда этап должен закончиться, прораб прикладывает фото или называет новую дату и причину. О задержке заказчика предупреждает менеджер. Объект на паузе? Спросят, когда работа продолжится.', icon: 'clock', kind: 'jobs',
    def: def({
      start: { kind: 'date', baseId: STAGES, field: 'rst_until', shift: { n: 0, unit: 'day', dir: 'before' }, time: '09:00', missed: true, filter: all(when('rst_status', 'in', ['plan', 'work', 'wait'])) }, title: 'Срок этапа: {{row.rst_name}}, {{row.rst_object}}',
      steps: [unless('rdu_open', 'Этап уже закрыт', all(when('rst_status', 'in', ['ready', 'done', 'off'])), [
        // На паузе не спрашивают, но и не забывают: вернётся объект в работу, и вопрос придёт сразу.
        condition('rdu_live', 'Объект на паузе?',
          branch('rdu_live_no', 'Да', all(when('row.rst_object.rob_status', 'eq', 'pause')),
            { id: 'rdu_wait', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('rob_status', 'ne', 'pause')), baseId: OBJECTS, target: 'ref:row.rst_object' },
            condition('rdu_moved', 'Срок этапа перенесли?', branch('rdu_moved_yes', 'Да', any(when('row.rst_object.rob_status', 'ne', 'work'), when('row.rst_until', 'gt', { ref: 'today' })), end('rdu_stop', 'Сейчас спрашивать не нужно', 'ok')), branch('rdu_moved_no', 'Нет', null))),
          branch('rdu_live_yes', 'Нет', null)),
        task('rdu_ask', foreman, 'отмечает, готов ли этап: {{row.rst_name}}, {{row.rst_object}}', workdays(1), [
          field('rdu_said', 'Этап готов?', 'list', { ...must, options: [choice('ready', 'Готов', 'green'), choice('later', 'Нужно ещё время', 'gold')] }), field('rdu_photo', 'Фото готового этапа', 'file', onlyFor('rdu_said', 'ready')),
          field('rdu_day', 'Когда закончите', 'date', onlyFor('rdu_said', 'later')), field('rdu_why', 'Почему сдвинулось', 'text', onlyFor('rdu_said', 'later')),
        ], { late: 'lead', view: [] }),
        condition('rdu_what', 'Этап готов?',
          branch('rdu_yes', 'Да', all(when('data.rdu_said', 'eq', 'ready')), stage('rdu_ready', 'ready', { rst_photo: ref('data.rdu_photo') })),
          branch('rdu_no', 'Нет', null, record('rdu_move', 'update', STAGES, 'source', { rst_until: ref('data.rdu_day') }), task('rdu_warn', boss, 'предупреждает заказчика: {{row.rst_object}}, «{{row.rst_name}}» закончим {{data.rdu_day}}. Причина: {{data.rdu_why}}', workdays(1)))),
      ], { then: [end('rdu_closed', 'Этап уже закрыт', 'ok')] })],
    }),
  }, bases),
  stage_accept: process({
    group: 'quality', gain: 'Этап не принят без фото, а счёт за принятый этап появляется сам.',
    name: 'Сдача этапа и оплата', about: 'Поставили «Готов к приёмке»: заказчик получает фото, менеджер узнаёт, есть ли замечания. Принят, и счёт за этап уже в «Оплатах». Замечания возвращаются прорабу.', icon: 'badge-check', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: STAGES, on: 'change', filter: all(when('rst_status', 'eq', 'ready')) }, title: 'Сдача этапа: {{row.rst_name}}, {{row.rst_object}}',
      steps: [unless('rac_alive', 'Этап больше не нужен', all(when('rst_status', 'eq', 'off')), [
        condition('rac_proof', 'Фото приложено?', branch('rac_proof_yes', 'Да', all(when('row.rst_photo', 'filled'))), branch('rac_proof_no', 'Нет', null,
          task('rac_shoot', foreman, 'прикладывает фото этапа: {{row.rst_name}}, {{row.rst_object}}', workdays(1), [field('rac_photo', 'Фото готового этапа', 'file', must)], { view: [] }), record('rac_keep', 'update', STAGES, 'source', { rst_photo: ref('data.rac_photo') }))),
        { ...tell('rac_say', 'row.rst_object.rob_client', 'Здравствуйте! Закончили этап «{{row.rst_name}}», фото приложили. Если есть замечания, напишите, и мы всё исправим.', notify('rac_tell', boss, 'Покажите заказчику фото этапа сами: {{row.rst_name}}, {{row.rst_object}}')), files: ['row.rst_photo'] } as Step,
        task('rac_ask', boss, 'показывает фото заказчику и узнаёт, принимает ли он этап: {{row.rst_name}}, {{row.rst_object}}', workdays(2), [
          field('rac_said', 'Этап приняли?', 'list', { ...must, options: [choice('yes', 'Приняли', 'green'), choice('fix', 'Есть замечания', 'red')] }), field('rac_what', 'Что исправить', 'long', onlyFor('rac_said', 'fix')),
        ], { late: 'lead' }),
        condition('rac_ok', 'Этап приняли?',
          branch('rac_no', 'Нет', all(when('data.rac_said', 'eq', 'fix')), stage('rac_return', 'work', { rst_note: ref('data.rac_what') }),
            task('rac_fix', foreman, 'исправляет замечания: {{data.rac_what}}. {{row.rst_name}}, {{row.rst_object}}', workdays(3), [field('rac_fixed', 'Фото после исправления', 'file', must)], { late: 'lead', view: [] }),
            // Снова «Готов к приёмке»: эту приёмку ведёт уже новая заявка.
            stage('rac_again', 'ready', { rst_photo: ref('data.rac_fixed') }), end('rac_next', 'Исправили, сдаём снова', 'ok')),
          branch('rac_yes', 'Да', null, stage('rac_done', 'done'),
            condition('rac_paid', 'За этап нужно заплатить?',
              // Этап вернули в работу и приняли снова: счёт за него уже есть.
              branch('rac_paid_yes', 'Да', all(when('row.rst_sum', 'gt', 0), when('row.rst_billed', 'eq', false)), bill('rac_bill', { what: { expr: 'текст({row.rst_object.rob_name}; ": "; {row.rst_name})' }, client: 'row.rst_object.rob_client', sum: 'row.rst_sum', more: { rob_pay: ref('row.rst_object') } }), record('rac_billed', 'update', STAGES, 'source', { rst_billed: val(true) })),
              branch('rac_paid_no', 'Нет', null)),
            howMany('rac_rest', 'Этапов осталось', STAGES, all(when('rst_object', 'has', { ref: 'row.rst_object' }), when('rst_status', 'in', ['plan', 'work', 'wait', 'ready']))),
            // Этапы вписывают и по одному: что этот последний, знает только человек. Объект уже сдали по другой такой задаче, и эта закроется сама.
            condition('rac_last', 'Открытых этапов больше нет?',
              branch('rac_last_yes', 'Да', all(when('data.rac_rest', 'eq', 0)), unless('rac_over', 'Объект уже сдан', all(when('rob_status', 'in', ['done', 'lost'])), [
                task('rac_close', boss, 'сдаёт объект: {{row.rst_object}}. Все этапы приняты', workdays(3), [field('rac_sure', 'Это был последний этап?', 'list', { ...must, options: [choice('yes', 'Да, объект сдан', 'green'), choice('more', 'Нет, будут ещё этапы', 'gold')] })], { late: 'lead' }),
                condition('rac_handed', 'Объект сдан?', branch('rac_handed_yes', 'Да', all(when('data.rac_sure', 'eq', 'yes')), record('rac_end', 'update', OBJECTS, 'ref:row.rst_object', { rob_status: val('done') })), branch('rac_handed_no', 'Нет', null)),
              ], { baseId: OBJECTS, target: 'ref:row.rst_object' })),
              branch('rac_last_no', 'Нет', null)))),
      ], { then: [end('rac_gone', 'Этап больше не нужен', 'ok')] })],
    }),
  }, bases),
  repair_extra: process({
    group: 'sales', gain: 'Работа, о которой не договаривались, не останется неоплаченной.',
    name: 'Дополнительная работа', about: 'Прораб пишет, что добавилось, менеджер называет цену и срок. Начинать можно, только когда заказчик согласился: тогда работа сама встаёт в этапы.', icon: 'flag', kind: 'jobs',
    def: def({
      title: 'Доп. работа: {{data.rxw_what}}, {{data.rxw_object}}',
      form: [field('rxw_object', 'Объект ремонта', 'link', { ...must, linkBaseId: OBJECTS, where: all(when('rob_status', 'in', ['work', 'pause'])) }), field('rxw_what', 'Что добавилось', 'text', must), field('rxw_photo', 'Фото', 'file')],
      steps: [
        task('rxw_price', someone('data.rxw_object.rob_manager', 'manager'), 'называет цену и срок: {{data.rxw_what}}, {{data.rxw_object}}', workdays(1), [
          field('rxw_sum', 'Цена для заказчика', 'money', { ...must, ...hiddenFrom('foreman', 'manager', 'owner') }), field('rxw_until', 'Когда сделаем', 'date', must), field('rxw_days', 'На сколько дней сдвинется сдача объекта', 'number', { ...must, default: val(0) }),
        ], { late: 'lead' }),
        { ...tell('rxw_say', 'data.rxw_object.rob_client', 'Здравствуйте! На объекте нужно добавить: {{data.rxw_what}}. Стоимость {{data.rxw_sum}}, сделаем до {{data.rxw_until}}. Без вашего согласия не начинаем. Согласны? Ответьте на это сообщение.', notify('rxw_tell', someone('data.rxw_object.rob_manager', 'manager'), 'Заказчику написать некуда, позвоните: {{data.rxw_object}}, {{data.rxw_what}}')), files: ['data.rxw_photo'] } as Step,
        task('rxw_ask', someone('data.rxw_object.rob_manager', 'manager'), 'узнаёт, согласен ли заказчик: {{data.rxw_what}}, {{data.rxw_object}}', workdays(2), [
          field('rxw_said', 'Заказчик согласен?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Нет', 'red')] }), field('rxw_proof', 'Снимок переписки или подпись', 'file', { hint: 'Пригодится, если потом возникнет спор' }),
        ], { late: 'lead' }),
        condition('rxw_ok', 'Заказчик согласен?',
          branch('rxw_yes', 'Да', all(when('data.rxw_said', 'eq', 'yes')),
            record('rxw_stage', 'create', STAGES, 'source', { rst_name: ref('data.rxw_what'), rst_object: ref('data.rxw_object'), rst_who: ref('data.rxw_object.rob_foreman'), rst_until: ref('data.rxw_until'), rst_status: val('plan'), rst_sum: ref('data.rxw_sum'), rst_extra: val(true) }),
            condition('rxw_shift', 'Сдача сдвигается?', branch('rxw_shift_yes', 'Да', all(when('data.rxw_days', 'gt', 0), when('data.rxw_object.rob_until', 'filled')), record('rxw_move', 'update', OBJECTS, 'ref:data.rxw_object', { rob_until: { expr: 'плюсдней({data.rxw_object.rob_until}; {data.rxw_days})' } })), branch('rxw_shift_no', 'Нет', null)),
            notify('rxw_go', starter, 'Можно начинать: {{data.rxw_what}}, {{data.rxw_object}}')),
          branch('rxw_no', 'Нет', null, notify('rxw_stop', starter, 'Не делаем, заказчик не согласен: {{data.rxw_what}}, {{data.rxw_object}}'), end('rxw_end', 'Заказчик не согласен', 'ok'))),
      ],
    }),
  }, bases),
  repair_cost: process({
    group: 'money', gain: 'Чек не потеряется, а перерасход видно в тот же день, а не после сдачи.',
    name: 'Расход по объекту', about: 'Прораб вписывает сумму и прикладывает чек: она сразу в расходах объекта и в финансах. Вышли за план, и решает управляющий. Платили свои деньги: их вернут.', icon: 'receipt', kind: 'payments',
    def: spendOn({
      ...spent, plan: 'rob_plan', cap: 'rob_sum',
      kinds: [{ id: 'stuff', label: 'Материалы', color: 'blue', category: 'categories.materials' }, { id: 'crew', label: 'Работа бригады', color: 'violet', category: 'categories.contractors' }, { id: 'rest', label: 'Доставка, вывоз, инструмент', color: 'slate', category: 'categories.prochie_rashody' }],
    }),
  }, bases),
  repair_cost_fix: process({
    group: null, name: 'Исправить расход по объекту', about: 'Ошиблись в сумме чека: лишнее сразу уходит из расходов объекта, а управляющий поправит и финансы.', icon: 'receipt', kind: 'payments', def: spendFix(spent),
  }, bases),
  ...tuned(moneyRecipes(), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const start = (...ids: string[]): Block => ({ id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ids.map((x) => `processes.${x}`) });
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', by: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: by, columns, filter });
const working = only(is('rob_status', 'in', ['work', 'pause']));

export const repair: Builtin = {
  id: 'repair', icon: 'house', name: 'Ремонт, отделка, строительная бригада',
  about: 'Объект от звонка до сдачи: замер, смета, договор, этапы с фото и оплатой. Доп. работы начинаются после согласия заказчика, чеки прораба сразу видны в расходах, а о задержке вы узнаёте первыми.',
  group: 'craft', words: 'стройка строитель прораб смета отделочник штукатурка плитка кровля фасад бассейн ландшафт благоустройство бригада интерьер под ключ демонтаж электромонтаж',
  fits: ['Ремонт квартир и офисов', 'Строительство домов и бань', 'Кровля и фасады', 'Электрика и сантехника на объекте', 'Ландшафт и благоустройство'],
  lacks: 'Смету система не считает: её прикладывают файлом. Графика этапов полосами и норм расхода материалов здесь нет. Согласие в переписке не заменяет подпись там, где её требует закон вашей страны.', later: ['telegram', 'mail', 'site'],
  examples: {
    repair_plan: [
      { rpl_name: 'Демонтаж', rpl_day: 5 }, { rpl_name: 'Черновая электрика и сантехника', rpl_day: 15 }, { rpl_name: 'Стяжка', rpl_day: 20 }, { rpl_name: 'Штукатурка', rpl_day: 35 }, { rpl_name: 'Плитка', rpl_day: 45 },
      { rpl_name: 'Шпаклёвка и грунтовка', rpl_day: 55 }, { rpl_name: 'Покраска или обои', rpl_day: 65 }, { rpl_name: 'Напольное покрытие', rpl_day: 72 }, { rpl_name: 'Двери и плинтусы', rpl_day: 78 },
      { rpl_name: 'Чистовая электрика и сантехника', rpl_day: 84 }, { rpl_name: 'Уборка и сдача', rpl_day: 90 },
    ],
  },
  parts() {
    const v = views({
      reports: [
        ...seen(['owner', 'manager'], 'debts'), ...seen(['owner'], 'paid'),
        { name: 'Прибыль по объектам', about: 'По каждому объекту: сколько заплатит заказчик, сколько уже потратили и что остаётся', roles: ['owner'], config: report('base', OBJECTS, { view: 'table', period: period('all'), filter: only(is('rob_status', 'in', ['work', 'pause', 'done'])), groups: [by('rob_name')], limit: 50, measures: [calc('total', 'С заказчика', 'sum', 'rob_total'), calc('spent', 'Потрачено', 'sum', 'rob_spent', undefined, 'down'), calc('left', 'Остаётся', 'sum', 'rob_profit')] }) },
        { name: 'Почему отказались от ремонта', about: 'Причины отказа за последние 90 дней: видно, терять заказы из-за цены или из-за сроков', roles: ['owner', 'manager'], config: report('base', OBJECTS, { view: 'shares', period: period('days90'), filter: only(is('rob_status', 'eq', 'lost')), groups: [by('rob_why')], measures: [amount('n', 'Объектов', undefined, 'down')] }) },
      ],
      sections: [
        {
          name: 'Объекты и заявки', icon: 'house', roles: ['manager'],
          blocks: [
            tasks, start('repair_new', 'repair_extra'), rows('board', 'Объекты', OBJECTS, 'board', 'rob_status', ['rob_name', 'rob_client', 'rob_sum', 'rob_until']), weekly(rows('measures', 'Замеры', OBJECTS, 'calendar', 'rob_measure', ['rob_name', 'rob_foreman', 'rob_phone'])),
            rows('stages', 'Этапы на приёмке и с близким сроком', STAGES, 'table', null, ['rst_name', 'rst_object', 'rst_until', 'rst_status', 'rst_sum'], { match: 'all', items: [is('rst_status', 'in', ['plan', 'work', 'wait', 'ready']), is('rst_until', 'lte', { ref: 'today' })] }), owe,
          ],
        },
        {
          name: 'Мои объекты', icon: 'wrench', roles: ['foreman'],
          blocks: [
            tasks, start('repair_cost', 'repair_extra', 'repair_cost_fix'), rows('stages', 'Этапы сейчас', STAGES, 'board', 'rst_status', ['rst_name', 'rst_object', 'rst_until'], only(is('rst_status', 'in', ['plan', 'work', 'wait', 'ready']), is('rst_until', 'soon', 14))),
            rows('objects', 'Объекты', OBJECTS, 'table', null, ['rob_name', 'rob_phone', 'rob_measure', 'rob_until', 'rob_status'], only(is('rob_status', 'in', ['visit', 'work', 'pause']))),
          ],
        },
        {
          name: 'Стройка в цифрах', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            show('income', 'third', 'Пришло за месяц', report('base', PAYMENTS, { view: 'number', compare: 'prev', period: period('month', 'pm_paid'), filter: only(is('pm_status', 'eq', 'paid')), measures: [calc('sum', 'Пришло', 'sum', 'pm_sum')] })),
            show('wait', 'third', 'Осталось получить', report('base', OBJECTS, { view: 'number', period: period('all'), filter: working, measures: [calc('sum', 'Осталось', 'sum', 'rob_left')] })),
            show('profit', 'third', 'Остаётся после расходов', report('base', OBJECTS, { view: 'number', period: period('all'), filter: working, measures: [calc('sum', 'Остаётся', 'sum', 'rob_profit')] })),
            rows('objects', 'Объекты в работе', OBJECTS, 'table', null, ['rob_name', 'rob_foreman', 'rob_until', 'rob_total', 'rob_paid', 'rob_plan', 'rob_spent', 'rob_profit'], working), tasks, start('repair_new', 'repair_cost', 'repair_cost_fix'),
            rows('late', 'Этапы опаздывают', STAGES, 'table', null, ['rst_name', 'rst_object', 'rst_who', 'rst_until', 'rst_status'], { match: 'all', items: [is('rst_status', 'in', ['plan', 'work', 'wait']), is('rst_until', 'lt', { ref: 'today' })] }),
            text('begin', '# С чего начать\n- **Типовые этапы.** Поправьте список и дни под свою работу: по нему составляется план каждого объекта.\n- **Люди.** Дайте прорабам роль «Прораб»: они увидят свои объекты без сумм договора.\n- **Ссылка.** Адрес формы для заявок лежит в процессе «Заявка на ремонт», его можно поставить в профиль и на сайт.\n- **Деньги.** Пришла оплата? Менеджер ставит «Оплачено» в списке «Кто ещё не заплатил», и доход запишется сам.'),
          ],
        },
      ],
    });
    /** Прораб знает адрес, сроки и что делать, а сколько стоит договор и что заработали, не видит. */
    const sums = ['rob_client', 'rob_sum', 'rob_extra', 'rob_total', 'rob_paid', 'rob_left', 'rob_plan', 'rob_spent', 'rob_profit', 'rob_offer', 'rob_contract', 'rob_why'];
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service', 'materials', 'contractors', 'refunds') }, kinds: kinds('sales', 'jobs', 'payments'), inbox: INBOX, processes: flows(),
      roles: { ...roles('manager', 'owner'), foreman: { name: 'Прораб', color: 'blue', about: 'Ездит на замеры, ведёт свои объекты, сдаёт этапы и прикладывает чеки', hireable: true } },
      bases: {
        ...CORE.bases, clients: clientBase(bases.clients, 'Кто заказывает ремонт'), repair_objects: { ...base('Объекты ремонта', 'house', 'Каждый объект от заявки до сдачи', objects), views: { ...board('rob_status'), sroki: { name: 'Сдача', type: 'calendar', config: { sort: [], columns: [], dateField: 'rob_until' } } } },
        repair_stages: { ...base('Этапы работ', 'list-checks', 'Что сделать на объекте, к какому сроку и сколько за это заплатят', stages), views: { ...board('rst_status'), ...calendar('rst_until') } }, repair_plan: base('Типовые этапы', 'list-checks', 'Обычный порядок работ: по нему составляется план нового объекта', plan), payments: paymentBase(bases.payments),
      },
      rights: {
        manager: {
          ...v.rights('manager'), inbox: 'all', kinds: { sales: run('all'), jobs: run('all'), payments: run('own') },
          bases: { clients: work, repair_objects: { ...work, hidden: ['rob_plan', 'rob_spent', 'rob_profit'] }, repair_stages: { ...work, remove: 'all', readonly: ['rst_billed'] }, repair_plan: look, payments: { ...work, readonly: ['pm_booked'] } },
        },
        foreman: {
          ...v.rights('foreman'), processes: { repair_cost: run('own'), repair_extra: run('own'), repair_cost_fix: run('own') },
          bases: { repair_objects: { ...look, view: 'own', hidden: sums }, repair_stages: { ...look, view: 'own', edit: 'own', hidden: ['rst_sum', 'rst_billed'], readonly: ['rst_name', 'rst_object', 'rst_who', 'rst_extra', 'rst_note'] } },
        },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'reports', 'personal', 'payroll_prepare', 'payroll_approve'], kinds: { sales: lead, jobs: lead, payments: lead },
          bases: { clients: keep, repair_objects: keep, repair_stages: keep, repair_plan: keep, payments: keep, staff: look },
        },
      },
    };
  },
};
