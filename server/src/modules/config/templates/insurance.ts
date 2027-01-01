// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Страховой агент и всё, что продлевают: главное здесь день, когда полис кончается. Клиент платит страховой компании, поэтому оплат клиентов нет, а доход это комиссия.
import type { Condition, FieldDef, Filter } from '@crm/shared/fields';
import type { Executor, Step } from '@crm/shared/process';
import { by, calc, count, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, any, back, branch, choice, CLEAR, condition, end, field, money, must, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show } from '../../views/samples.ts';
import { aboutUs, aboutUsSet, byHand, byRole, callMe, inquiry, whoIs } from '../recipes/pipeline.ts';
import { notToday, onDate, tell, withClient } from '../recipes/steps.ts';
import { client, clientBase, CLIENTS, clients, def, INBOX, kinds, roles } from './common.ts';
import { ACCOUNT, base, CORE, keep, lead, look, own, process, role, run, views, type Builtin } from './kit.ts';

const POLICIES = 'bases.policies';
const CLAIMS = 'bases.claims';
const REASONS = [choice('price', 'Дорого', 'gold'), choice('other', 'Ушли к другим', 'red'), choice('silent', 'Не дозвонились', 'slate'), choice('sold', 'Продали или больше не нужно', 'violet'), choice('bad', 'Недовольны выплатой', 'pink')];
const KIND = [
  choice('car', 'Авто', 'blue'), choice('home', 'Жильё', 'teal'), choice('health', 'Здоровье', 'green'), choice('life', 'Жизнь', 'pink'), choice('trip', 'Поездка', 'gold'), choice('biz', 'Бизнес', 'violet'), choice('service', 'Обслуживание по договору', 'slate'), choice('licence', 'Лицензия или подписка', 'orange'),
];
const gone = all(when('ip_status', 'in', ['off', 'lost']));

const people = clients(
  client.who, client.from, client.agree, client.born,
  field('ip_count', 'Действующих полисов', 'rollup', { linkBaseId: POLICIES, via: 'ip_client', op: 'count', where: all(when('ip_status', 'eq', 'on')), partial: true, hint: 'Считается само' }),
);
const policies: FieldDef[] = [
  field('ip_name', 'Полис', 'text', { ...must, hint: 'Например, машина, Ким' }), field('ip_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('ip_kind', 'Вид', 'list', { options: KIND }), field('ip_what', 'Что застраховано', 'text', { hint: 'Машина и номер, адрес, кто едет' }),
  field('ip_status', 'Статус', 'list', { initial: { value: 'ask' }, options: [choice('ask', 'Считаем', 'gold'), choice('make', 'Оформляем', 'blue'), choice('on', 'Действует', 'green'), choice('next', 'Продлён', 'teal'), choice('over', 'Закончился', 'brown'), choice('off', 'Не продлили', 'slate'), choice('lost', 'Отказ', 'red')] }),
  field('ip_day', 'Когда связаться', 'date', { showWhen: all(when('ip_status', 'eq', 'ask')), hint: 'В этот день придёт задача' }), field('ip_firm', 'Страховая компания', 'text'), field('ip_no', 'Номер полиса', 'text'), field('ip_from', 'Действует с', 'date'), field('ip_until', 'Действует до', 'date'), field('ip_term', 'Срок, дней', 'formula', { resultType: 'number', expr: 'если(пусто({ip_from}) или пусто({ip_until}); ""; дней({ip_from}; {ip_until}) + 1)' }), field('ip_price', 'Стоимость', 'money'),
  field('ip_part', 'Следующий взнос', 'date', { hint: 'Пусто, если всё оплачено сразу' }), field('ip_part_sum', 'Сумма взноса', 'money'),
  field('ip_fee', 'Наша комиссия', 'money', { hint: 'Или ваш доход, если клиент платит вам' }), field('ip_due', 'Комиссию ждём до', 'date'), field('ip_got', 'Комиссия получена', 'bool'), field('ip_booked', 'Записано в доход', 'money', { hint: 'Ставит процесс «Комиссия пришла»: столько попало в финансы. Сами не меняйте' }),
  field('ip_why', 'Почему отказались', 'list', { showWhen: gone, requiredWhen: gone, options: REASONS }), field('ip_who', 'Кто ведёт полис', 'user', { owner: true, initial: { ref: 'me' } }), field('ip_file', 'Файл полиса', 'file', { personal: true }),
];
const claims: FieldDef[] = [
  field('ic_name', 'Случай', 'text', { ...must, hint: 'Коротко и без подробностей: этот текст виден в уведомлениях' }), field('ic_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('ic_policy', 'Полис', 'link', { linkBaseId: POLICIES }), field('ic_when', 'Когда случилось', 'date'), field('ic_what', 'Что случилось', 'long', { personal: true }),
  field('ic_status', 'Статус', 'list', { initial: { value: 'new' }, options: [choice('new', 'Новый', 'red'), choice('docs', 'Собираем документы', 'gold'), choice('sent', 'Компания рассматривает', 'blue'), choice('paid', 'Выплатили', 'green'), choice('no', 'Отказали', 'slate')] }),
  field('ic_until', 'Подать в компанию до', 'date'), field('ic_docs', 'Каких документов не хватает', 'long'), field('ic_paid', 'Сколько выплатили', 'money'), field('ic_who', 'Кто помогает', 'user', { owner: true, initial: { ref: 'me' } }), field('ic_files', 'Фото и документы', 'file', { personal: true }),
];
const bases: Record<string, FieldDef[]> = { clients: people, policies, claims };
const agent: Executor = { kind: 'ref', ref: 'row.@owner', otherwise: byRole('insurer') };
const waitDay = (id: string, day: string): Step => ({ id, kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: day, filter: all() });

const flows = () => ({
  policy_lead: process({
    group: null, name: 'Заявка на полис', about: 'Клиент пишет, что застраховать, и заявка сразу у агента: на звонок даётся рабочий час. Клиент, у которого уже есть полис, попадёт к своему агенту.', icon: 'inbox', kind: 'sales',
    def: def({
      start: { kind: 'link' }, title: 'Заявка: {{data.il_kind}}, {{data.il_name}}', form: [...callMe('il'), field('il_kind', 'Что застраховать', 'list', { ...must, options: KIND }), field('il_what', 'Расскажите подробнее', 'text', { hint: 'Марка и год машины, адрес и площадь, даты поездки' }), ...aboutUs('il')],
      steps: inquiry('il', {
        base: POLICIES, client: 'ip_client', asks: 'insurer', set: { ip_name: { expr: 'текст({data.il_kind}; ": "; {data.il_name})' }, ip_kind: ref('data.il_kind'), ip_what: ref('data.il_what'), ip_status: val('ask') }, person: aboutUsSet('il'), action: 'звонит по заявке: {{data.il_name}}, {{data.il_phone}}. {{data.il_kind}}. {{data.il_what}}',
        talk: { label: 'Поговорили, считаем', form: [field('il_day', 'Когда отправить варианты', 'date', { ...must, hint: 'В этот день придёт задача' })], set: { ip_day: ref('data.il_day') } },
        lost: { options: REASONS, silent: 'silent', set: (why) => ({ ip_status: val('lost'), ip_why: why }) },
      }),
    }),
  }, bases),
  policy_new: process({
    group: null, name: 'Новый полис', about: 'Клиент позвонил сам или вы переносите сюда действующие полисы: запись заведена, и дальше система следит за датами. Клиента с тем же телефоном второй раз не будет.', icon: 'shield', kind: 'sales',
    def: def({
      title: 'Новый полис: {{data.im_kind}}',
      form: [
        ...whoIs('im'), field('im_kind', 'Что страхуем', 'list', { ...must, options: KIND }), field('im_what', 'Подробнее⟨поле⟩', 'text', { hint: 'Машина и номер, адрес, кто едет' }), field('im_how', 'Что сейчас', 'list', { ...must, options: [choice('ask', 'Нужно посчитать', 'gold'), choice('make', 'Уже решили, оформляем или вносим готовый', 'blue')] }),
        field('im_day', 'Когда отправить варианты', 'date', { showWhen: all(when('im_how', 'eq', 'ask')), requiredWhen: all(when('im_how', 'eq', 'ask')) }),
      ],
      steps: byHand('im', {
        base: POLICIES, client: 'ip_client', set: { ip_name: { expr: 'текст({data.im_kind}; ": "; если(пусто({data.im_name}); {data.im_client.cl_name}; {data.im_name}))' }, ip_kind: ref('data.im_kind'), ip_what: ref('data.im_what'), ip_status: val('ask'), ip_day: ref('data.im_day') },
        steps: (n) => [condition(`im_make${n}`, 'Уже решили?', branch(`im_make${n}_yes`, 'Да', all(when('data.im_how', 'eq', 'make')), record(`im_go${n}`, 'update', POLICIES, `step:im_card${n}`, { ip_status: val('make') })), branch(`im_make${n}_no`, 'Нет', null))],
      }),
    }),
  }, bases),
  policy_next: process({
    group: null, name: 'Варианты и решение клиента', about: 'В назначенный день агент отправляет варианты или спрашивает, что решили. Сейчас застрахован у других? Поставьте день, когда его полис кончается, и система напомнит.', icon: 'clock', kind: 'sales',
    def: onDate('iq', {
      base: POLICIES, field: 'ip_day', shift: { n: 0, unit: 'day', dir: 'before' }, time: '09:00', open: [when('ip_status', 'eq', 'ask')], title: 'Варианты для клиента: {{row.ip_name}}', who: agent, ask: 'отправляет варианты или узнаёт, что решили: {{row.ip_name}}. {{row.ip_what}}', question: ['Что решил клиент', 'Что решил клиент?'],
      next: { id: 'next', label: 'Думает или пока застрахован у других', color: 'gold', day: 'Когда связаться снова', set: { ip_day: notToday('data.iq_day') } },
      ends: [{ id: 'make', label: 'Согласился, оформляем', color: 'green', set: { ip_status: val('make') } }, { id: 'lost', label: 'Отказ', color: 'red', form: [field('iq_why', 'Почему отказ', 'list', { ...must, options: REASONS })], set: { ip_status: val('lost'), ip_why: ref('data.iq_why') } }],
    }),
  }, bases),
  policy_make: process({
    group: null, name: 'Оформить полис', about: 'Компания, номер, даты, стоимость и комиссия вписаны в одном месте. С этого дня система сама следит за взносами, концом полиса и за тем, пришла ли комиссия.', icon: 'badge-check', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: POLICIES, on: 'change', filter: all(when('ip_status', 'eq', 'make')) }, title: 'Оформить: {{row.ip_name}}',
      steps: [
        task('ib_fill', agent, 'оформляет полис: {{row.ip_name}}. {{data.ib_note}}', workdays(2), [
          field('ib_firm', 'Страховая компания', 'text', { ...must, default: ref('row.ip_firm') }), field('ib_no', 'Номер полиса', 'text'), field('ib_from', 'Действует с', 'date', { ...must, default: ref('row.ip_from') }), field('ib_until', 'Действует до', 'date', { ...must, default: ref('row.ip_until') }), field('ib_price', 'Стоимость', 'money', { ...must, default: ref('row.ip_price') }),
          field('ib_part', 'Следующий взнос', 'date', { hint: 'Пусто, если всё оплачено сразу' }), field('ib_part_sum', 'Сумма взноса', 'money', { showWhen: all(when('ib_part', 'filled')), requiredWhen: all(when('ib_part', 'filled')) }),
          field('ib_fee', 'Наша комиссия', 'money', { ...must, default: ref('row.ip_fee'), hint: 'Ноль, если комиссии нет' }), field('ib_due', 'Комиссию ждём до', 'date', { showWhen: all(when('ib_fee', 'gt', 0)), requiredWhen: all(when('ib_fee', 'gt', 0)) }), field('ib_file', 'Файл полиса', 'file', { personal: true }),
        ], { late: 'lead' }),
        condition('ib_right', 'Даты по порядку?', branch('ib_wrong', 'Нет', any(when('data.ib_until', 'lte', { ref: 'data.ib_from' }), when('data.ib_until', 'lt', { ref: 'today' })), { id: 'ib_note_step', kind: 'calc', field: field('ib_note', 'Подсказка', 'text'), expr: '"Последний день раньше первого или уже прошёл. Такой полис не продлить, впишите даты нового."' }, back('ib_fix', 'ib_fill')), branch('ib_fine', 'Да', null)),
        record('ib_done', 'update', POLICIES, 'source', {
          ip_status: val('on'), ip_firm: ref('data.ib_firm'), ip_no: ref('data.ib_no'), ip_from: ref('data.ib_from'), ip_until: ref('data.ib_until'), ip_price: ref('data.ib_price'), ip_part: ref('data.ib_part'), ip_part_sum: ref('data.ib_part_sum'), ip_fee: ref('data.ib_fee'), ip_due: ref('data.ib_due'), ip_file: ref('data.ib_file'),
        }),
      ],
    }),
  }, bases),
  policy_renew: process({
    group: null, name: 'Пора продлевать', about: 'За месяц до конца агент получает задачу с данными прошлого полиса. Продлевает? Новый полис на тот же срок уже заполнен, остаётся проверить. Ушёл? Видно, почему. Полис на поездку продлевать не просят: он закрывается сам.', icon: 'repeat', kind: 'sales',
    def: def({
      start: { kind: 'date', baseId: POLICIES, field: 'ip_until', shift: { n: 30, unit: 'day', dir: 'before' }, time: '09:00', missed: true, filter: all(when('ip_status', 'eq', 'on')) }, title: 'Продлить: {{row.ip_name}}, до {{row.ip_until}}',
      steps: [
        condition('ir_short', 'Полис на поездку или совсем короткий?',
          branch('ir_short_yes', 'Да', { match: 'any', items: [when('row.ip_kind', 'eq', 'trip'), all(when('row.ip_term', 'lt', 60), when('row.ip_kind', 'ne', 'service'), when('row.ip_kind', 'ne', 'licence'))] },
            { id: 'ir_end_step', kind: 'calc', field: field('ir_end', 'День после полиса', 'date'), expr: 'плюсдней({row.ip_until}; 1)' }, waitDay('ir_past', 'data.ir_end'),
            condition('ir_same', 'Полис не поменяли?', branch('ir_same_yes', 'Да', all(when('row.ip_status', 'eq', 'on'), when('row.ip_until', 'lt', { ref: 'today' })), record('ir_over', 'update', POLICIES, 'source', { ip_status: val('over') })), branch('ir_same_no', 'Нет', null)), end('ir_bye', 'Короткий полис закончился', 'ok')),
          branch('ir_short_no', 'Нет', null)),
        task('ir_ask', agent, 'предлагает продлить: {{row.ip_name}}, действует до {{row.ip_until}}. {{row.ip_what}}. {{row.ip_firm}}, {{row.ip_price}}', workdays(3), [
          field('ir_said', 'Что решил клиент', 'list', { ...must, options: [choice('yes', 'Продлевает', 'green'), choice('later', 'Думает', 'gold'), choice('no', 'Не продлевает', 'red')] }),
          field('ir_day', 'Когда спросить снова', 'date', { showWhen: all(when('ir_said', 'eq', 'later')), requiredWhen: all(when('ir_said', 'eq', 'later')), hint: 'До последнего дня полиса' }),
          field('ir_why', 'Почему отказались', 'list', { showWhen: all(when('ir_said', 'eq', 'no')), requiredWhen: all(when('ir_said', 'eq', 'no')), options: REASONS }),
        ], { late: 'lead' }),
        condition('ir_what', 'Что решил клиент?',
          branch('ir_later', 'Думает', all(when('data.ir_said', 'eq', 'later')), waitDay('ir_wait', 'data.ir_day'),
            condition('ir_still', 'Полис всё ещё ждёт решения?', branch('ir_still_yes', 'Да', all(when('row.ip_status', 'eq', 'on')), back('ir_again', 'ir_ask')), branch('ir_still_no', 'Нет', null, end('ir_solved', 'Решили раньше', 'ok')))),
          branch('ir_no', 'Не продлевает', all(when('data.ir_said', 'eq', 'no')), record('ir_off', 'update', POLICIES, 'source', { ip_status: val('off'), ip_why: ref('data.ir_why') })),
          branch('ir_yes', 'Продлевает', null,
            { ...record('ir_new', 'create', POLICIES, 'source', {
              ip_name: ref('row.ip_name'), ip_client: ref('row.ip_client'), ip_kind: ref('row.ip_kind'), ip_what: ref('row.ip_what'), ip_firm: ref('row.ip_firm'), ip_price: ref('row.ip_price'), ip_fee: ref('row.ip_fee'), ip_from: { expr: 'плюсдней({row.ip_until}; 1)' }, ip_until: { expr: 'плюсмесяцев({row.ip_until}; если(пусто({row.ip_term}); 12; макс(округлить({row.ip_term} / 30.4368; 0); 1)))' }, ip_status: val('make'),
            }), owner: agent },
            record('ir_old', 'update', POLICIES, 'source', { ip_status: val('next') }))),
      ],
    }),
  }, bases),
  policy_part: process({
    group: null, name: 'Взнос по полису', about: 'За пять дней клиент узнаёт, сколько и до какого числа заплатить, а агент проверяет, что взнос прошёл. Никто не останется без защиты из-за забытого платежа.', icon: 'bell', kind: 'sales',
    def: def({
      start: { kind: 'date', baseId: POLICIES, field: 'ip_part', shift: { n: 5, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('ip_status', 'eq', 'on')) }, title: 'Взнос: {{row.ip_name}}, {{row.ip_part}}',
      steps: [
        tell('ix_say', 'row.ip_client', 'Здравствуйте! До {{row.ip_part}} нужно оплатить взнос по полису: {{row.ip_part_sum}}. Если не успеть, защита может прекратиться. Есть вопросы? Ответьте на это сообщение.', task('ix_call', agent, 'напоминает клиенту о взносе: {{row.ip_name}}, {{row.ip_part_sum}} до {{row.ip_part}}', workdays(1))),
        { ...task('ix_look', agent, 'проверяет, что взнос оплачен: {{row.ip_name}}, {{row.ip_part_sum}} до {{row.ip_part}}', workdays(1), [
          field('ix_said', 'Взнос оплачен?', 'list', { ...must, options: [choice('paid', 'Да', 'green'), choice('off', 'Платить не будут', 'red')], hint: 'Ещё не оплачен? Позвоните клиенту и вернитесь к этой задаче' }), field('ix_next', 'Следующий взнос', 'date', { showWhen: all(when('ix_said', 'eq', 'paid')), hint: 'Пусто, если это был последний' }),
          field('ix_why', 'Почему отказались', 'list', { showWhen: all(when('ix_said', 'eq', 'off')), requiredWhen: all(when('ix_said', 'eq', 'off')), options: REASONS }),
        ], { late: 'lead' }), due: { ref: 'row.ip_part' } } as Step,
        condition('ix_what', 'Взнос оплачен?', branch('ix_paid', 'Да', all(when('data.ix_said', 'eq', 'paid')), record('ix_save', 'update', POLICIES, 'source', { ip_part: ref('data.ix_next') })), branch('ix_off', 'Нет', null, record('ix_stop', 'update', POLICIES, 'source', { ip_status: val('off'), ip_why: ref('data.ix_why'), ip_part: CLEAR }))),
      ],
    }),
  }, bases),
  policy_fee: process({
    group: null, name: 'Комиссия пришла', about: 'Отметили «Комиссия получена», и доход сам попал в финансы. Один раз, сколько бы ни меняли полис.', icon: 'wallet', kind: 'payments',
    def: def({
      start: { kind: 'row', baseId: POLICIES, on: 'change', filter: all(when('ip_got', 'eq', true), when('ip_booked', 'empty'), when('ip_fee', 'gt', 0)) }, title: 'Комиссия: {{row.ip_name}}, {{row.ip_fee}}',
      steps: [record('ie_mark', 'update', POLICIES, 'source', { ip_booked: ref('row.ip_fee') }), money('ie_money', 'income', 'categories.commission', ACCOUNT, ref('row.ip_booked'), '{{row.ip_firm}}: {{row.ip_name}}')],
    }),
  }, bases),
  policy_fee_fix: process({
    group: null, name: 'Комиссию исправили', about: 'Доход уже в финансах, а сумму в полисе поменяли или отметку «Комиссия получена» сняли: управляющий получает задачу поправить и финансы. Отчёты не разойдутся.', icon: 'circle-x', kind: 'payments',
    def: def({
      start: { kind: 'row', baseId: POLICIES, on: 'change', filter: { match: 'all', items: [when('ip_booked', 'filled'), any(when('ip_got', 'eq', false), when('ip_fee', 'ne', { ref: 'row.ip_booked' }))] } }, title: 'Комиссию исправили: {{row.ip_name}}',
      steps: [
        task('iw_fix', role('owner'), 'исправляет комиссию: {{row.ip_name}}. В финансах {{row.ip_booked}}, а в полисе теперь {{row.ip_fee}}, получена: {{row.ip_got}}', workdays(1), [field('iw_done', 'В финансах исправлено', 'bool', { ...must, onlyYes: true, hint: 'В «Финансах» отмените прежний доход и запишите верный' })], { late: 'lead' }),
        condition('iw_what', 'Комиссия получена?', branch('iw_yes', 'Да', all(when('row.ip_got', 'eq', true)), record('iw_sum', 'update', POLICIES, 'source', { ip_booked: ref('row.ip_fee') })), branch('iw_no', 'Нет', null, record('iw_clear', 'update', POLICIES, 'source', { ip_booked: CLEAR }))),
      ],
    }),
  }, bases),
  policy_fee_late: process({
    group: null, name: 'Комиссия не пришла', about: 'День прошёл, а комиссии нет: управляющий сверяет её со страховой компанией. Недоплату видно сразу, а не через полгода.', icon: 'search', kind: 'payments',
    def: onDate('iz', {
      base: POLICIES, field: 'ip_due', shift: { n: 1, unit: 'day', dir: 'after' }, open: [when('ip_got', 'eq', false), when('ip_fee', 'gt', 0)], title: 'Комиссия не пришла: {{row.ip_name}}', who: role('owner'), ask: 'сверяет комиссию с компанией {{row.ip_firm}}: {{row.ip_name}}, {{row.ip_fee}}', due: workdays(3), question: ['Что с комиссией', 'Что с комиссией?'],
      next: { id: 'next', label: 'Обещают позже', color: 'gold', day: 'Ждём до' },
      ends: [{ id: 'got', label: 'Пришла', color: 'green', form: [field('iz_sum', 'Сколько пришло', 'money', { ...must, default: ref('row.ip_fee') })], set: { ip_fee: ref('data.iz_sum'), ip_got: val(true) } }, { id: 'no', label: 'Не заплатят', color: 'red', set: { ip_fee: val(0), ip_due: CLEAR } }],
    }),
  }, bases),
  claim_link: process({
    group: null, name: 'Сообщить о страховом случае', about: 'Клиент открывает ссылку прямо на месте: пишет, что случилось, и прикладывает фото. Агент узнаёт в ту же минуту, а подробностей в уведомлениях нет.', icon: 'inbox', kind: 'support',
    def: def({
      start: { kind: 'link' }, title: 'Страховой случай: {{data.ik_name}}', form: [field('ik_name', 'Как вас зовут', 'text', must), field('ik_phone', 'Телефон', 'phone', { ...must, hint: 'Тот, который знает ваш агент' }), field('ik_when', 'Когда случилось', 'date', must), field('ik_what', 'Что случилось', 'long', { ...must, personal: true }), field('ik_files', 'Фото', 'file', { personal: true })],
      steps: [
        ...withClient('ik', { name: 'data.ik_name', phone: 'data.ik_phone' }, (row, n) => [({
          ...record(`ik_card${n}`, 'create', CLAIMS, 'source', { ic_name: { expr: 'текст("Случай: "; {data.ik_name})' }, ic_client: ref(row), ic_when: ref('data.ik_when'), ic_what: ref('data.ik_what'), ic_files: ref('data.ik_files'), ic_status: val('new') }),
          owner: n === 1 ? { kind: 'ref', ref: 'step.ik_find.@owner', otherwise: byRole('insurer') } : byRole('insurer'),
        } as Step),
        // Клиента отдаём тому же агенту: иначе звонить за час просят, а телефона он не видит.
        { ...record(`ik_his${n}`, 'update', CLIENTS, `ref:${row}`, {}), owner: { kind: 'ref', ref: `step.ik_card${n}.@owner`, otherwise: byRole('insurer') } } as Step]),
        end('ik_end', 'Мы получили ваше сообщение. Агент скоро позвонит. Ничего не выбрасывайте и сфотографируйте всё вокруг', 'ok'),
      ],
    }),
  }, bases),
  claim: process({
    group: null, name: 'Страховой случай', about: 'Агент звонит за рабочий час, собирает документы к сроку и узнаёт решение компании. Клиент знает, что происходит, а случай не теряется между звонками.', icon: 'heart', kind: 'support',
    def: def({
      start: { kind: 'row', baseId: CLAIMS, on: 'create', filter: all(when('ic_status', 'eq', 'new')) }, title: 'Страховой случай: {{row.ic_name}}',
      steps: [
        task('ia_call', agent, 'звонит клиенту и объясняет, что делать: {{row.ic_name}}, {{row.ic_client.cl_phone}}', { n: 1, unit: 'hour', work: true }, [
          field('ia_policy', 'Полис', 'link', { linkBaseId: POLICIES, default: ref('row.ic_policy') }), field('ia_until', 'Подать в компанию до', 'date', { ...must, hint: 'Этот срок написан в условиях полиса' }), field('ia_docs', 'Каких документов не хватает', 'long'),
        ], { late: 'lead' }),
        record('ia_save', 'update', CLAIMS, 'source', { ic_policy: ref('data.ia_policy'), ic_until: ref('data.ia_until'), ic_docs: ref('data.ia_docs'), ic_status: val('docs') }),
        { ...task('ia_send', agent, 'собирает документы и подаёт в компанию до {{row.ic_until}}: {{row.ic_name}}. Не хватает: {{row.ic_docs}}', workdays(3), [
          field('ia_sent', 'Документы поданы?', 'list', { ...must, options: [choice('yes', 'Подали', 'green'), choice('no', 'Ещё собираем', 'gold')] }), field('ia_more', 'Чего ещё не хватает', 'long', { showWhen: all(when('ia_sent', 'eq', 'no')) }), field('ia_day', 'Когда проверить', 'date', { showWhen: all(when('ia_sent', 'eq', 'no')), requiredWhen: all(when('ia_sent', 'eq', 'no')) }),
        ], { late: 'lead' }), due: { ref: 'data.ia_until' } } as Step,
        condition('ia_ready', 'Документы поданы?', branch('ia_not', 'Нет', all(when('data.ia_sent', 'eq', 'no')), record('ia_docs2', 'update', CLAIMS, 'source', { ic_docs: ref('data.ia_more') }), waitDay('ia_wait', 'data.ia_day'), back('ia_again', 'ia_send')), branch('ia_yes', 'Да', null)),
        record('ia_given', 'update', CLAIMS, 'source', { ic_status: val('sent'), ic_docs: CLEAR }),
        task('ia_ask', agent, 'узнаёт решение компании: {{row.ic_name}}', workdays(5), [
          field('ia_said', 'Что решила компания', 'list', { ...must, options: [choice('paid', 'Выплатили', 'green'), choice('no', 'Отказали', 'red'), choice('wait', 'Ещё рассматривает', 'gold')] }), field('ia_sum', 'Сколько выплатили', 'money', { showWhen: all(when('ia_said', 'eq', 'paid')), requiredWhen: all(when('ia_said', 'eq', 'paid')) }), field('ia_next', 'Когда спросить снова', 'date', { showWhen: all(when('ia_said', 'eq', 'wait')), requiredWhen: all(when('ia_said', 'eq', 'wait')) }),
        ], { late: 'lead' }),
        condition('ia_what', 'Что решила компания?',
          branch('ia_still', 'Ещё рассматривает', all(when('data.ia_said', 'eq', 'wait')), waitDay('ia_rest', 'data.ia_next'), back('ia_retry', 'ia_ask')),
          branch('ia_paid', 'Выплатили', all(when('data.ia_said', 'eq', 'paid')), record('ia_done', 'update', CLAIMS, 'source', { ic_status: val('paid'), ic_paid: ref('data.ia_sum') }), tell('ia_say', 'row.ic_client', 'Здравствуйте! По вашему страховому случаю есть решение: компания выплатила {{data.ia_sum}}. Есть вопросы? Ответьте на это сообщение.', task('ia_tell', agent, 'сообщает клиенту о выплате {{data.ia_sum}}: {{row.ic_name}}', workdays(1)))),
          branch('ia_no', 'Отказали', null, record('ia_refused', 'update', CLAIMS, 'source', { ic_status: val('no') }), task('ia_why', agent, 'объясняет клиенту отказ и что можно сделать дальше: {{row.ic_name}}', workdays(1)))),
      ],
    }),
  }, bases),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const rows = (id: string, title: string, baseId: string, columns: string[], ...filter: (Condition | Filter)[]): Block => ({ id, kind: 'base', width: 'full', title, baseId, view: 'table', field: null, columns, filter: { match: 'all', items: filter } });
const got = is('ip_got', 'eq', true);

export const insurance: Builtin = {
  id: 'insurance', icon: 'shield', name: 'Страховой агент и всё, что продлевают',
  about: 'Все полисы с датами окончания в одном месте. За месяц до конца приходит задача продлить, и новый полис уже заполнен данными прошлого. Взносы, страховые случаи и комиссия компаний не теряются.',
  group: 'service', words: 'страхование страховка страховой полис каско автострахование продление полисов пролонгация брокер страховщик', fits: ['Страховой агент и брокер', 'Договоры на годовое обслуживание', 'Продление лицензий и подписок'],
  lacks: 'Цены страховых компаний система не считает и полисы у них не выпускает: вы оформляете там, где привыкли, а сюда вписываете готовое. Решение о выплате принимает страховая компания. Процент агентам сам не начисляется: правило вы включаете в разделе «Мотивация».', later: ['mail', 'telegram', 'site'],
  parts() {
    const v = views({
      reports: [
        { name: 'Продлили и потеряли', about: 'Полисы, которые заканчивались в этом году: сколько продлили и сколько ушло, по месяцам', roles: ['insurer', 'owner'], config: report('base', POLICIES, { view: 'bars', period: period('year', 'ip_until'), filter: only(is('ip_status', 'in', ['next', 'off'])), groups: [by('ip_until', 'month')], measures: [count('kept', 'Продлили', only(is('ip_status', 'eq', 'next'))), count('off', 'Не продлили', only(is('ip_status', 'eq', 'off')), 'down')] }) },
        { name: 'Продления по агентам', about: 'Сколько полисов каждый продлил и потерял в этом квартале', roles: ['owner'], config: report('base', POLICIES, { view: 'rating', compare: 'prev', period: period('quarter', 'ip_until'), filter: only(is('ip_status', 'in', ['next', 'off'])), groups: [by('ip_who')], measures: [count('kept', 'Продлили', only(is('ip_status', 'eq', 'next'))), count('off', 'Не продлили', only(is('ip_status', 'eq', 'off')), 'down')] }) },
        { name: 'Почему уходят от нас', about: 'Причины, по которым отказались или не продлили, за год', roles: ['insurer', 'owner'], config: report('base', POLICIES, { view: 'shares', period: period('year'), filter: only(is('ip_status', 'in', ['off', 'lost'])), groups: [by('ip_why')], measures: [count('n', 'Полисов', undefined, 'down')] }) },
        { name: 'Комиссия по страховым компаниям', about: 'Сколько каждая компания заплатила и сколько ещё должна, за год', roles: ['owner'], config: report('base', POLICIES, { view: 'table', period: period('year', 'ip_from'), filter: only(is('ip_fee', 'gt', 0)), groups: [by('ip_firm')], limit: 30, measures: [calc('got', 'Получили', 'sum', 'ip_fee', only(got)), calc('wait', 'Ждём', 'sum', 'ip_fee', only(is('ip_got', 'eq', false)))] }) },
      ],
      sections: [
        {
          name: 'Мои полисы', icon: 'shield', roles: ['insurer'],
          blocks: [
            tasks, { id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ['processes.policy_new'] },
            rows('soon', 'Кончаются в ближайшие 30 дней', POLICIES, ['ip_name', 'ip_client', 'ip_until', 'ip_firm', 'ip_price'], is('ip_status', 'eq', 'on'), is('ip_until', 'soon', 30)), rows('open', 'Считаем и оформляем', POLICIES, ['ip_name', 'ip_client', 'ip_kind', 'ip_status', 'ip_day'], is('ip_status', 'in', ['ask', 'make'])),
            { id: 'claim', kind: 'form', width: 'half', title: 'Записать страховой случай', baseId: CLAIMS, fields: ['ic_name', 'ic_client', 'ic_policy', 'ic_when', 'ic_what', 'ic_files'] },
            show('count', 'half', 'Действующих полисов', report('base', POLICIES, { view: 'number', period: period('all'), filter: only(is('ip_status', 'eq', 'on')), measures: [count('n', 'Полисов')] })),
          ],
        },
        {
          name: 'Страхование сегодня', icon: 'shield', roles: ['owner'],
          blocks: [
            tasks, show('fee', 'half', 'Комиссию ещё ждём', report('base', POLICIES, { view: 'number', period: period('all'), filter: only(is('ip_got', 'eq', false), is('ip_status', 'in', ['on', 'next'])), measures: [calc('sum', 'Ждём', 'sum', 'ip_fee')] })),
            show('kept', 'half', 'Продлили и потеряли в этом году', report('base', POLICIES, { view: 'shares', period: period('year', 'ip_until'), filter: only(is('ip_status', 'in', ['next', 'off'])), groups: [by('ip_status')], measures: [count('n', 'Полисов')] })), show('fresh', 'half', 'Считаем сейчас', report('base', POLICIES, { view: 'number', period: period('all'), filter: only(is('ip_status', 'eq', 'ask')), measures: [count('n', 'Заявок')] })),
            rows('over', 'Срок прошёл, а решения нет', POLICIES, ['ip_name', 'ip_until', 'ip_who', 'ip_price'], is('ip_status', 'eq', 'on'), when('ip_until', 'lt', { ref: 'today' })), rows('claims', 'Страховые случаи в работе', CLAIMS, ['ic_name', 'ic_status', 'ic_until', 'ic_who'], any(when('ic_status', 'in', ['new', 'docs', 'sent']))),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      categories: { ...CORE.categories, commission: { name: 'Комиссионный доход', kind: 'income' } }, kinds: kinds('sales', 'support', 'payments'),
      roles: { insurer: { name: 'Страховой агент', color: 'blue', about: 'Считает варианты, оформляет и продлевает полисы, помогает при страховом случае', hireable: true }, ...roles('owner') },
      bases: {
        ...CORE.bases, clients: clientBase(people, 'Кого вы страхуете и сколько у него действующих полисов'),
        policies: { ...base('Полисы', 'shield', 'Что застраховано, где, на сколько и когда продлевать', policies), views: { po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: 'ip_status' } }, konchayutsya: { name: 'Когда кончаются', type: 'calendar', config: { sort: [], columns: [], dateField: 'ip_until', filter: all(when('ip_status', 'eq', 'on')) } } } },
        claims: { ...base('Страховые случаи', 'heart', 'Что случилось, каких документов не хватает и что решила компания', claims), views: { po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: 'ic_status' } } } },
      },
      inbox: INBOX, processes: flows(),
      rights: {
        // Комиссию отмечает тот, кто сверяет её с компанией, поэтому сам агент эту отметку не меняет.
        insurer: { ...v.rights('insurer'), inbox: 'own', caps: ['personal'], bases: { clients: own, policies: { ...own, readonly: ['ip_got', 'ip_booked'] }, claims: own }, kinds: { sales: run('own'), support: run('own') } },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve', 'reports', 'personal'],
          bases: { clients: keep, policies: keep, claims: keep, staff: look }, kinds: { sales: lead, support: lead, payments: lead },
        },
      },
    };
  },
};
