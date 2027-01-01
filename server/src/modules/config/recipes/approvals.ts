// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Документ, договор и просьба, которые должен кто-то увидеть и одобрить. Отказ это не конец: автор исправляет и отправляет снова.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, Ref, Step } from '@crm/shared/process';
import { all, approval, back, branch, choice, condition, end, field, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { def, kinds, roles } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book } from './book.ts';
import { board, calendar, fromLimit, LIMIT, onDate } from './steps.ts';

const DOCS = 'bases.company_papers';
const docs: FieldDef[] = [
  field('cpr_name', 'Документ', 'text', must), field('cpr_file', 'Файл', 'file'), field('cpr_who', 'Автор', 'user'), field('cpr_day', 'Когда согласован', 'date'),
  field('cpr_status', 'Статус', 'list', { initial: { value: 'wait' }, options: [choice('wait', 'Согласуют', 'gold'), choice('fix', 'Исправляют', 'orange'), choice('ok', 'Согласован', 'green')] }),
];
export const CONTRACTS = 'bases.contracts';
export const contracts: FieldDef[] = [
  field('ctr_name', 'Договор', 'text', { ...must, hint: 'О чём он' }), field('ctr_with', 'С кем', 'text'), field('ctr_sum', 'Сумма', 'money'), field('ctr_until', 'Действует до', 'date'), field('ctr_who', 'Кто ведёт', 'user'),
  field('ctr_status', 'Статус', 'list', { initial: { value: 'wait' }, options: [choice('wait', 'Согласуем', 'gold'), choice('sign', 'Подписываем', 'blue'), choice('on', 'Действует', 'green'), choice('off', 'Закончился', 'slate'), choice('no', 'Не подписали', 'red')] }), field('ctr_file', 'Файл', 'file'),
];
export const contractBase = () => ({ ...base('Договоры', 'file-text', 'С кем договорились, о чём и до какого числа', contracts), views: { ...board('ctr_status'), ...calendar('ctr_until') } });
const fields = { company_papers: docs, contracts };

/**
 * Одобрить или вернуть автору. Поле с файлом одно и то же и в заявке, и в исправлении, поэтому следующий видит уже новую версию.
 * fix: что делает автор, если вернули. change: что записать в строку, когда вернули и когда исправили. to: с какого шага начать снова.
 */
const review = (id: string, who: Executor, action: string, file: Ref, fix: string, to: string, change: (id: string, state: 'fix' | 'wait') => Step[]): Step => ({
  ...approval(id, who, action, workdays(2)),
  branches: [
    branch(`${id}_yes`, 'Подтверждено', null),
    branch(`${id}_no`, 'Отказ', null, ...change(`${id}_a`, 'fix'), task(`${id}_fix`, starter, fix, workdays(3), [field(file.slice('data.'.length), 'Файл', 'file', must)], { late: 'lead' }), ...change(`${id}_b`, 'wait'), back(`${id}_again`, to)),
  ],
});
const FIX_DOC = 'исправляет документ по замечанию: {{data.dcs_what}}';
const FIX_CONTRACT = 'исправляет договор по замечанию: {{data.cta_what}}';
const doc = (id: string, state: 'fix' | 'wait'): Step[] => [record(id, 'update', DOCS, 'step:dcs_card', { cpr_status: val(state), ...(state === 'wait' ? { cpr_file: ref('data.dcs_file') } : {}) })];
const contract = (id: string, state: 'fix' | 'wait'): Step[] => (state === 'fix' ? [] : [record(id, 'update', CONTRACTS, 'step:cta_card', { ctr_file: ref('data.cta_file') })]);

export const approvals = book('papers', () => ({
  document_ok: {
    name: 'Согласование документа', about: 'Видно, у кого сейчас документ и что просили исправить. Согласованный лежит в одном месте, и старую версию никто не возьмёт.', icon: 'file-text', kind: 'paperwork', every: true, words: 'приказ положение регламент утвердить проверить подписать визировать правки замечания',
    def: def({
      title: 'Документ: {{data.dcs_what}}',
      form: [field('dcs_what', 'Что согласуем', 'text', must), field('dcs_file', 'Файл', 'file', must), field('dcs_first', 'Кто согласует', 'user', must), field('dcs_second', 'Кто смотрит после него', 'user', { hint: 'Пусто, если хватит одного' }), field('dcs_note', 'На что обратить внимание', 'long')],
      steps: [
        record('dcs_card', 'create', DOCS, 'source', { cpr_name: ref('data.dcs_what'), cpr_file: ref('data.dcs_file'), cpr_who: ref('req.starter'), cpr_status: val('wait') }),
        review('dcs_one', { kind: 'ref', ref: 'data.dcs_first' }, 'согласует документ: {{data.dcs_what}}', 'data.dcs_file', FIX_DOC, 'dcs_one', doc),
        condition('dcs_more', 'Нужен ещё один голос?', branch('dcs_yes', 'Да', all(when('data.dcs_second', 'filled')), review('dcs_two', { kind: 'ref', ref: 'data.dcs_second' }, 'согласует документ после первого: {{data.dcs_what}}', 'data.dcs_file', FIX_DOC, 'dcs_one', doc)), branch('dcs_no', 'Нет', null)),
        record('dcs_done', 'update', DOCS, 'step:dcs_card', { cpr_status: val('ok'), cpr_day: ref('today') }),
        notify('dcs_tell', starter, 'Документ согласован: {{data.dcs_what}}'),
      ],
    }),
  },
  contract_ok: {
    name: 'Согласование договора', about: 'Договор читают до подписи, а не после. Крупный смотрит управляющий, подписанный лежит в базе вместе со сроком, и о конце срока можно напомнить.', icon: 'handshake', kind: 'paperwork', words: 'контракт юрист подписать подписание соглашение поставщик клиент аренда условия',
    asks: { limit: LIMIT('cta_big') },
    def: def({
      title: 'Договор: {{data.cta_with}}, {{data.cta_what}}',
      form: [
        field('cta_with', 'С кем', 'text', must), field('cta_what', 'О чём', 'text', must), field('cta_sum', 'Сумма', 'money', { hint: 'Пусто, если суммы в нём нет' }), field('cta_until', 'Действует до', 'date'), field('cta_file', 'Файл', 'file', must),
        field('cta_law', 'Кто проверит текст', 'user', { hint: 'Юрист или тот, кто в этом разбирается. Пусто: сразу к управляющему' }),
      ],
      steps: [
        record('cta_card', 'create', CONTRACTS, 'source', { ctr_name: ref('data.cta_what'), ctr_with: ref('data.cta_with'), ctr_sum: ref('data.cta_sum'), ctr_until: ref('data.cta_until'), ctr_who: ref('req.starter'), ctr_file: ref('data.cta_file'), ctr_status: val('wait') }),
        condition('cta_read', 'Есть кому проверить текст?', branch('cta_has', 'Да', all(when('data.cta_law', 'filled')), review('cta_text', { kind: 'ref', ref: 'data.cta_law' }, 'проверяет текст договора: {{data.cta_with}}, {{data.cta_what}}', 'data.cta_file', FIX_CONTRACT, 'cta_text', contract)), branch('cta_none', 'Нет', null)),
        fromLimit('cta_big', 'data.cta_sum', review('cta_ok', role('owner'), 'согласует договор: {{data.cta_with}}, {{data.cta_what}}, {{data.cta_sum}}', 'data.cta_file', FIX_CONTRACT, 'cta_read', contract)),
        record('cta_go', 'update', CONTRACTS, 'step:cta_card', { ctr_status: val('sign') }),
        task('cta_sign', starter, 'подписывает договор со второй стороной: {{data.cta_with}}', workdays(5), [
          field('cta_said', 'Подписали?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Не договорились', 'red')] }), field('cta_signed', 'Подписанный договор', 'file', { showWhen: all(when('cta_said', 'eq', 'yes')), requiredWhen: all(when('cta_said', 'eq', 'yes')) }),
        ], { late: 'lead' }),
        condition('cta_what_now', 'Подписали?',
          branch('cta_no', 'Нет', all(when('data.cta_said', 'eq', 'no')), record('cta_lost', 'update', CONTRACTS, 'step:cta_card', { ctr_status: val('no') }), end('cta_end', 'Договор не подписали')),
          branch('cta_yes', 'Да', null, record('cta_done', 'update', CONTRACTS, 'step:cta_card', { ctr_status: val('on'), ctr_file: ref('data.cta_signed') }))),
      ],
    }),
  },
  contract_end: {
    name: 'Договор заканчивается', about: 'Договор не кончится внезапно: заранее придёт задача продлить его или спокойно закончить. Внесли договор поздно, и задача придёт сразу.', icon: 'bell', kind: 'paperwork', words: 'срок договора продлить продление истекает расторгнуть напомнить',
    asks: { days: { name: 'За сколько дней напомнить', at: 'start.shift.n', max: 365 } },
    def: onDate('cte', {
      base: CONTRACTS, field: 'ctr_until', shift: { n: 30, unit: 'day', dir: 'before' }, open: [when('ctr_status', 'eq', 'on')], title: 'Договор заканчивается: {{row.ctr_with}}, {{row.ctr_name}}',
      who: { kind: 'ref', ref: 'row.ctr_who', otherwise: { kind: 'role', roleId: 'roles.owner', team: 'any' } }, ask: 'решает, продлевать ли договор: {{row.ctr_with}}, {{row.ctr_name}}, до {{row.ctr_until}}', due: workdays(5), question: ['Что с договором', 'Что с договором?'],
      next: { id: 'next', label: 'Продлили', color: 'green', day: 'До какого дня' }, ends: [{ id: 'off', label: 'Не продлеваем', color: 'slate', set: { ctr_status: val('off') } }],
    }),
  },
  general_request: {
    name: 'Общая заявка', about: 'Просьба, для которой нет своего процесса, тоже не потеряется: управляющий решает и сразу называет, кто сделает.', icon: 'inbox', kind: 'paperwork', every: true, words: 'просьба служебная записка разрешение идея предложение справка разное заявление',
    def: def({
      title: 'Заявка: {{data.grq_what}}', form: [field('grq_what', 'Что нужно', 'text', must), field('grq_why', 'Зачем', 'long'), field('grq_until', 'К какому дню', 'date'), field('grq_files', 'Файлы', 'file')],
      steps: [
        { ...approval('grq_ok', role('owner'), 'решает по просьбе: {{req.starter}}, {{data.grq_what}}', workdays(1)), form: [field('grq_who', 'Кто сделает', 'user', { hint: 'Пусто: сделает тот, кто просит' })] },
        { ...task('grq_do', { kind: 'ref', ref: 'data.grq_who', otherwise: starter }, 'делает: {{data.grq_what}}', workdays(2), [field('grq_done', 'Что сделано', 'long', must), field('grq_proof', 'Файлы с результатом', 'file')], { late: 'lead' }), due: { ref: 'data.grq_until' } },
        condition('grq_other', 'Делал кто-то другой?', branch('grq_yes', 'Да', all(when('data.grq_who', 'filled')), approval('grq_check', starter, 'проверяет, всё ли сделано: {{data.grq_what}}', workdays(2), 'grq_do')), branch('grq_no', 'Нет', null)),
      ],
    }),
  },
}), fields, () => ({ kinds: kinds('paperwork'), roles: roles('owner'), bases: { company_papers: { ...base('Документы компании', 'folder-open', 'Что согласовано и чем сейчас пользоваться', docs), views: board('cpr_status') }, contracts: contractBase() } }));
