// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Общие дела: проект, встреча, публикация, неделя команды. Поручения из них уходят в процесс «Поручение сотруднику», второй раз его здесь не пишут.
import type { FieldDef } from '@crm/shared/fields';
import type { FormField, Operand, Ref, Step } from '@crm/shared/process';
import { all, approval, back, branch, choice, condition, end, field, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { clientBase, CLIENTS, clients, def, kinds, roles } from '../templates/common.ts';
import { base, role, staff as people } from '../templates/kit.ts';
import { agProjects, projectBase } from '../templates/agency.ts';
import { book } from './book.ts';
import { board, calendar, count, fromLimit, howMany, LIMIT } from './steps.ts';
import { taskRecipes } from './tasks.ts';

const PROJECTS = 'bases.projects';
const MEETINGS = 'bases.meeting_notes';
const notes: FieldDef[] = [field('mno_topic', 'О чём говорили', 'text', must), field('mno_day', 'Когда', 'date'), field('mno_who', 'Кто был', 'text'), field('mno_said', 'Что решили', 'long')];
const POSTS = 'bases.posts';
const places = [choice('site', 'Сайт', 'blue'), choice('social', 'Соцсети', 'violet'), choice('letter', 'Рассылка', 'teal'), choice('other', 'Другое', 'slate')];
const posts: FieldDef[] = [
  field('pst_what', 'О чём', 'text', must), field('pst_where', 'Где выйдет', 'list', { options: places }), field('pst_day', 'Когда выйдет', 'date'), field('pst_who', 'Кто пишет', 'user'),
  field('pst_status', 'Статус', 'list', { initial: { value: 'write' }, options: [choice('write', 'Пишем', 'blue'), choice('check', 'На проверке', 'gold'), choice('ready', 'Ждёт своего дня', 'teal'), choice('out', 'Вышло', 'green')] }), field('pst_text', 'Текст', 'long'), field('pst_file', 'Картинка', 'file'), field('pst_link', 'Ссылка', 'url'),
];
const REPORTS = 'bases.week_reports';
const reports: FieldDef[] = [
  field('wrp_name', 'Сотрудник', 'text', must), field('wrp_who', 'Кто отвечает', 'user'), field('wrp_day', 'Последний день недели', 'date'), field('wrp_did', 'Что сделано', 'long'), field('wrp_next', 'Что дальше', 'long'), field('wrp_stuck', 'Что мешает', 'long'), field('wrp_help', 'Чем помогли', 'long'),
];
const STAFF = 'bases.staff';
/** Кто работает и входит в CRM: остальным задачу не отправить. */
const working = all(when('st_user', 'filled'), when('st_status', 'ne', 'dismissed'));
const fields = { staff: people.fields, clients: clients(), projects: agProjects, meeting_notes: notes, posts, week_reports: reports };

/**
 * Раздать поручения по одному: вписали дело, оно ушло человеку, вписали следующее. first: с какого шага повторить.
 * Ждать их здесь не нужно: у каждого поручения своя заявка, срок и приёмка.
 */
const handOut = (id: string, who: Parameters<typeof task>[1], action: string, what: (text: Ref) => Operand): Step[] => {
  const form: FormField[] = [field(`${id}_task`, 'Что сделать', 'text', must), field(`${id}_who`, 'Кому', 'user', must), field(`${id}_day`, 'К какому дню', 'date', must), field(`${id}_more`, 'Есть ещё дела', 'bool', { hint: 'Отметьте, и форма откроется снова' })];
  return [
    task(`${id}_add`, who, action, workdays(2), form, { late: 'lead' }),
    { id: `${id}_go`, kind: 'subprocess', title: 'Отдать поручение', processId: 'processes.errand', wait: false, inputs: [{ fieldId: 'er_who', value: ref(`data.${id}_who`) }, { fieldId: 'er_what', value: what(`data.${id}_task`) }, { fieldId: 'er_until', value: ref(`data.${id}_day`) }] },
    condition(`${id}_next`, 'Есть ещё дела?', branch(`${id}_yes`, 'Да', all(when(`data.${id}_more`, 'eq', true)), count(`${id}_task`, 'Что сделать', 'text', '""'), back(`${id}_again`, `${id}_add`)), branch(`${id}_no`, 'Нет', null)),
  ];
};
const post = (id: string, value: string, more = {}): Step => record(id, 'update', POSTS, 'step:pbl_card', { pst_status: val(value), ...more });

export const projects = book('tasks', () => ({
  ...taskRecipes(),
  project_start: {
    name: 'Запуск проекта', about: 'Проект начинается с цели, срока и человека, который за него отвечает. Первые дела сразу уходят исполнителям.', icon: 'rocket', kind: 'work', words: 'новый проект старт цель этапы план бюджет команда открыть',
    asks: { limit: { ...LIMIT('prj_big'), name: 'С какого бюджета нужно согласие' } },
    def: def({
      title: 'Проект: {{data.prj_name}}',
      form: [
        field('prj_name', 'Название', 'text', must), field('prj_goal', 'Что получим в конце', 'long', must), field('prj_until', 'Сдать до', 'date', must), field('prj_lead', 'Кто отвечает за проект', 'user', must), field('prj_client', 'Для какого клиента', 'link', { linkBaseId: CLIENTS, hint: 'Пусто, если делаете для себя' }), field('prj_budget', 'Бюджет', 'money'),
      ],
      steps: [
        fromLimit('prj_big', 'data.prj_budget', approval('prj_ok', role('owner'), 'утверждает проект: {{data.prj_name}}, до {{data.prj_until}}', workdays(3))),
        record('prj_card', 'create', PROJECTS, 'source', { ap_name: ref('data.prj_name'), ap_client: ref('data.prj_client'), ap_manager: ref('data.prj_lead'), ap_budget: ref('data.prj_budget'), ap_until: ref('data.prj_until'), ap_status: val('plan') }),
        ...handOut('prt', { kind: 'ref', ref: 'data.prj_lead' }, 'раздаёт первые дела по проекту: {{data.prj_name}}. Цель: {{data.prj_goal}}', (text) => ({ expr: `текст({data.prj_name}; ": "; {${text}})` })),
        record('prj_go', 'update', PROJECTS, 'step:prj_card', { ap_status: val('work') }),
      ],
    }),
  },
  meeting: {
    name: 'Поручения после встречи', about: 'Договорились и сделали: решения записаны, а каждое поручение ушло человеку со сроком.', icon: 'users', kind: 'work', every: true, words: 'совещание планёрка протокол договорённости итоги собрание решения задачи',
    def: def({
      title: 'Встреча: {{data.mee_what}}', form: [field('mee_what', 'О чём говорили', 'text', must), field('mee_day', 'Когда', 'date', { ...must, default: ref('today') }), field('mee_who', 'Кто был', 'text'), field('mee_said', 'Что решили', 'long', must), field('mee_tasks', 'Есть поручения', 'bool')],
      steps: [
        record('mee_card', 'create', MEETINGS, 'source', { mno_topic: ref('data.mee_what'), mno_day: ref('data.mee_day'), mno_who: ref('data.mee_who'), mno_said: ref('data.mee_said') }),
        condition('mee_any', 'Есть поручения?', branch('mee_yes', 'Да', all(when('data.mee_tasks', 'eq', true)), ...handOut('met', starter, 'записывает поручение после встречи: {{data.mee_what}}', ref)), branch('mee_no', 'Нет', null)),
      ],
    }),
  },
  publication: {
    name: 'Публикация', about: 'Пост выходит в свой день и без ошибок: один пишет, другой проверяет, а в день выхода никто не забудет нажать кнопку.', icon: 'megaphone', kind: 'work', words: 'пост контент статья соцсети блог контент-план публикации согласовать текст маркетинг реклама',
    def: def({
      title: 'Публикация: {{data.pbl_what}}, {{data.pbl_day}}', form: [field('pbl_what', 'О чём', 'text', must), field('pbl_where', 'Где выйдет', 'list', { ...must, options: places }), field('pbl_day', 'Когда выйдет', 'date', must), field('pbl_who', 'Кто пишет', 'user', must), field('pbl_note', 'Что важно сказать', 'long')],
      steps: [
        record('pbl_card', 'create', POSTS, 'source', { pst_what: ref('data.pbl_what'), pst_where: ref('data.pbl_where'), pst_day: ref('data.pbl_day'), pst_who: ref('data.pbl_who'), pst_status: val('write') }),
        task('pbl_write', { kind: 'ref', ref: 'data.pbl_who' }, 'готовит публикацию к {{data.pbl_day}}: {{data.pbl_what}}', workdays(2), [field('pbl_text', 'Текст', 'long', must), field('pbl_file', 'Картинка', 'file')], { late: 'lead' }),
        post('pbl_wait', 'check', { pst_text: ref('data.pbl_text'), pst_file: ref('data.pbl_file') }),
        approval('pbl_ok', role('owner'), 'проверяет публикацию перед выходом: {{data.pbl_what}}', workdays(1), 'pbl_write'),
        post('pbl_ready', 'ready'),
        { id: 'pbl_day_wait', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.pbl_day', filter: all() },
        task('pbl_out', { kind: 'ref', ref: 'data.pbl_who' }, 'публикует сегодня: {{data.pbl_what}}', workdays(1), [field('pbl_link', 'Ссылка на публикацию', 'url')], { late: 'lead' }),
        post('pbl_done', 'out', { pst_link: ref('data.pbl_link') }),
      ],
    }),
  },
  week_answer: {
    name: 'Рассказ о неделе', about: 'Один сотрудник коротко пишет, что сделано, что дальше и что мешает. Если что-то мешает, управляющий отвечает в течение дня.', icon: 'message-circle', kind: 'work', words: 'отчёт сотрудника неделя статус что мешает итоги',
    def: def({
      title: 'Неделя: {{data.wka_who}}, {{data.wka_day}}', form: [field('wka_who', 'Кто рассказывает', 'user', must), field('wka_day', 'Последний день недели', 'date', { ...must, default: ref('today') })],
      steps: [
        task('wka_tell', { kind: 'ref', ref: 'data.wka_who' }, 'рассказывает о своей неделе', workdays(1), [field('wka_did', 'Что сделано', 'long', must), field('wka_next', 'Что дальше', 'long', must), field('wka_stuck', 'Что мешает', 'long', { hint: 'Пусто, если всё идёт хорошо' })]),
        record('wka_card', 'create', REPORTS, 'source', { wrp_name: ref('data.wka_who'), wrp_who: ref('data.wka_who'), wrp_day: ref('data.wka_day'), wrp_did: ref('data.wka_did'), wrp_next: ref('data.wka_next'), wrp_stuck: ref('data.wka_stuck') }),
        condition('wka_help', 'Что-то мешает?',
          branch('wka_yes', 'Да', all(when('data.wka_stuck', 'filled')), task('wka_boss', role('owner'), 'решает, чем помочь: {{data.wka_who}}. {{data.wka_stuck}}', workdays(1), [field('wka_said', 'Чем поможем', 'long', must)], { late: 'lead' }), record('wka_save', 'update', REPORTS, 'step:wka_card', { wrp_help: ref('data.wka_said') }), notify('wka_back', { kind: 'ref', ref: 'data.wka_who' }, 'Ответ на то, что мешало: {{data.wka_said}}')),
          branch('wka_no', 'Нет', null)),
      ],
    }),
  },
  week_report: {
    name: 'Отчёт команды за неделю', about: 'В конце недели каждый сам получает три вопроса. Управляющий видит ответы в одном месте и знает, что мешает, без лишней встречи.', icon: 'chart-column', kind: 'work', words: 'еженедельный отчёт пятница итоги недели команда статусы сотрудники',
    first: 'Заведите в базе «Сотрудники» карточки и укажите в них, с каким входом в CRM работает человек: вопросы получат только они',
    asks: { day: { name: 'В какой день недели, от 1 до 7', hint: '1: понедельник, 5: пятница', at: 'start.days.0', min: 1, max: 7 }, time: { name: 'Во сколько спрашивать', kind: 'time', at: 'start.time' } },
    def: def({
      start: { kind: 'schedule', every: 'week', day: 5, days: [5], time: '15:00' }, title: 'Отчёт за неделю, {{today}}',
      steps: [
        howMany('wkr_count', 'Кого спросить', STAFF, working),
        condition('wkr_any', 'Есть кого спросить?', branch('wkr_any_no', 'Нет', all(when('data.wkr_count', 'eq', 0)), end('wkr_none', 'Спрашивать некого: заведите карточки сотрудников и укажите в них вход в CRM')), branch('wkr_any_yes', 'Да', null)),
        {
          id: 'wkr_all', kind: 'each', title: 'Спросить каждого сотрудника', baseId: STAFF, filter: working, order: 'old', limit: 500, sum: null,
          branches: [branch('wkr_one', 'Каждый сотрудник', null, { id: 'wkr_ask', kind: 'subprocess', title: 'Спросить о неделе', processId: 'processes.week_answer', wait: false, inputs: [{ fieldId: 'wka_who', value: ref('step.wkr_all.st_user') }, { fieldId: 'wka_day', value: ref('today') }] })],
        },
      ],
    }),
  },
}), fields, () => ({
  kinds: kinds('work'), roles: roles('owner'),
  bases: {
    staff: base(people.name, people.icon, 'Карточки людей: по ним работают кадры и зарплаты', people.fields), clients: clientBase(fields.clients), projects: projectBase(),
    meeting_notes: base('Итоги встреч', 'users', 'О чём говорили и что решили', notes), posts: { ...base('План публикаций', 'megaphone', 'Что, где и когда выйдет', posts), views: { ...board('pst_status'), ...calendar('pst_day') } }, week_reports: base('Отчёты за неделю', 'chart-column', 'Что сделано и что мешает', reports),
  },
}));
