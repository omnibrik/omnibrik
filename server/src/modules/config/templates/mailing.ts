// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Рассылка по общей базе клиентов: только тем, кто разрешил. Перед отправкой видно, сколько человек её получит, после: кому дошло. Ответили «стоп», и клиенту больше не пишут.
import type { FieldDef } from '@crm/shared/fields';
import type { ProcessDef, Step } from '@crm/shared/process';
import { calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, approval, branch, choice, condition, end, field, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { count } from '../recipes/orders.ts';
import { howMany, tell } from '../recipes/steps.ts';
import { client, clientBase, CLIENTS, clients, def, INBOX, kinds, roles } from './common.ts';
import { base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';
import { DELIVERED, MAILINGS, mailings, TOPICS } from './letters.ts';

const people = clients(client.agree, client.last);
const bases: Record<string, FieldDef[]> = { clients: people, mailings };
const may = when('cl_agree', 'eq', true);
const WHO = { all: all(may), quiet: all(may, when('cl_last', 'lte', { ref: 'data.mlg_before' })) };
type Who = keyof typeof WHO;
/** У каждой строки свой проход: письмо уходит одному человеку, и чужих адресов он не видит. text: имя берётся из строки этого прохода. */
const send = (key: Who, text: string): Step[] => {
  const sum = (name: string, title: string): Step => ({ ...count(`mlg_${name}`, title, 'number', { expr: `{step.mlg_${key}.@${name}}` }), id: `mlg_${key}_${name}` });
  return [
    { id: `mlg_${key}`, kind: 'each', title: 'Написать каждому клиенту', baseId: CLIENTS, filter: WHO[key], order: 'old', limit: 10_000, sum: null, branches: [branch(`mlg_${key}_one`, 'Каждому клиенту', null, { id: `mlg_${key}_say`, kind: 'message', text, files: ['data.mlg_file'], wait: false, reply: null, due: null })] },
    sum('total', 'Получателей'), sum('done', 'Дошло'), sum('failed', 'Не дошло'),
  ];
};
const letter: ProcessDef = def({
  title: 'Рассылка: {{data.mlg_name}}',
  form: [
    field('mlg_name', 'Тема⟨письма⟩', 'text', { ...must, hint: 'Для вас: клиент видит только текст' }), field('mlg_who', 'Кому', 'list', { ...must, options: [choice('all', 'Всем, кто разрешил писать', 'blue'), choice('quiet', 'Только тем, кто давно не был', 'gold')] }),
    field('mlg_days', 'Не были больше, дней', 'number', { default: val(60), showWhen: all(when('mlg_who', 'eq', 'quiet')), requiredWhen: all(when('mlg_who', 'eq', 'quiet')) }), field('mlg_topic', 'О чём', 'list', { options: TOPICS }), field('mlg_text', 'Текст', 'long', { ...must, hint: 'Имя клиента и «здравствуйте» подставятся сами' }), field('mlg_file', 'Картинка или файл', 'file'),
  ],
  steps: [
    count('mlg_before', 'Были не позже', 'date', { expr: 'плюсдней(сегодня(); 0 - макс({data.mlg_days}; 0))' }),
    condition('mlg_how', 'Кому пишем?', branch('mlg_how_all', 'Всем', all(when('data.mlg_who', 'eq', 'all')), howMany('mlg_n', 'Получателей', CLIENTS, WHO.all)), branch('mlg_how_quiet', 'Кто давно не был', null, { ...howMany('mlg_n', 'Получателей', CLIENTS, WHO.quiet), id: 'mlg_n2_step' } as Step)),
    condition('mlg_some', 'Есть кому писать?', branch('mlg_some_yes', 'Да', all(when('data.mlg_n', 'gt', 0))), branch('mlg_some_no', 'Нет', null, end('mlg_empty', 'Писать некому: ни один такой клиент не разрешил. Отметка «Можно писать о новостях» лежит в карточке клиента'))),
    approval('mlg_ok', role('owner'), 'разрешает рассылку «{{data.mlg_name}}», получателей: {{data.mlg_n}}. {{data.mlg_text}}', workdays(1)),
    condition('mlg_go', 'Кому отправить?', branch('mlg_go_all', 'Всем', all(when('data.mlg_who', 'eq', 'all')), ...send('all', '{{step.mlg_all.cl_name}}, здравствуйте!\n\n{{data.mlg_text}}\n\nНе хотите получать такие сообщения? Ответьте словом «стоп».')), branch('mlg_go_quiet', 'Кто давно не был', null, ...send('quiet', '{{step.mlg_quiet.cl_name}}, здравствуйте!\n\n{{data.mlg_text}}\n\nНе хотите получать такие сообщения? Ответьте словом «стоп».'))),
    record('mlg_card', 'create', MAILINGS, 'source', { ml_name: ref('data.mlg_name'), ml_topic: ref('data.mlg_topic'), ml_text: ref('data.mlg_text'), ml_total: ref('data.mlg_total'), ml_done: ref('data.mlg_done'), ml_failed: ref('data.mlg_failed') }),
    condition('mlg_any', 'Хоть кому-то дошло?',
      branch('mlg_any_yes', 'Да', all(when('data.mlg_done', 'gt', 0)), notify('mlg_tell', starter, 'Рассылка «{{data.mlg_name}}» закончена. Дошло: {{data.mlg_done}}, не дошло: {{data.mlg_failed}}')),
      branch('mlg_any_no', 'Нет', null, notify('mlg_warn', starter, 'Рассылка «{{data.mlg_name}}» никому не дошла. Откройте заявку: у каждого получателя написано почему. Чаще всего не подключена почта или бот Телеграма, а через обычный номер или аккаунт мессенджера рассылки не уходят'))),
  ],
});
/** Этими словами клиент просит не писать. На каждом языке свои. */
const STOP = ['стоп', 'отписаться', 'не пишите мне'];
const stop: ProcessDef = def({
  start: { kind: 'client', channels: [], words: STOP, on: 'any', baseId: CLIENTS }, title: 'Просит не писать: {{client.name}}',
  steps: [
    // Написал только это слово: сомнений нет. В длинном сообщении «стоп» бывает и о другом, поэтому его читает человек.
    condition('mls_clear', 'Кроме этой просьбы ничего нет?',
      branch('mls_clear_yes', 'Да', { match: 'any', items: STOP.map((w) => when('client.text', 'eq', w)) }),
      branch('mls_clear_no', 'Нет', null,
        task('mls_check', role('manager'), 'читает сообщение: просит ли клиент больше не писать? {{client.name}}: {{client.text}}', workdays(1), [field('mls_said', 'Просит не писать?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Нет, это о другом', 'slate')] })], { late: 'lead' }),
        condition('mls_about', 'Просит не писать?', branch('mls_about_no', 'Нет', all(when('data.mls_said', 'eq', 'no')), end('mls_other', 'Клиент писал о другом', 'ok')), branch('mls_about_yes', 'Да', null)))),
    condition('mls_known', 'Клиент найден?',
      branch('mls_yes', 'Да', all(when('row.cl_name', 'filled')), record('mls_off', 'update', CLIENTS, 'source', { cl_agree: val(false) })),
      branch('mls_no', 'Нет', null, task('mls_find', role('manager'), 'находит клиента и снимает отметку «Можно писать о новостях»: {{client.name}}, {{client.text}}', workdays(1)))),
    tell('mls_say', null, 'Хорошо, новостей больше не будет. Сообщения о ваших заказах и записях продолжат приходить.', notify('mls_lost', role('manager'), 'Клиент просил не писать, а ответить ему не вышло: {{client.name}}. Новости ему больше не придут')),
  ],
});

const rows = (id: string, title: string, baseId: string, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view: 'table', field: null, columns, filter });
export const mailing: Builtin = {
  id: 'mailing', icon: 'mail', name: 'Рассылка клиентам',
  about: 'Новости и акции получают только те, кто разрешил, каждый со своим именем. Перед отправкой видно, сколько человек это прочитает, а после: кому дошло и кому нет. Ответили «стоп», и клиенту больше не пишут.',
  group: 'addon', words: 'письма новости акции скидки маркетинг массовая отправка вернуть клиентов', fits: ['Новости и акции для клиентов', 'Приглашения на встречи', 'Вернуть тех, кто давно не был'],
  lacks: 'Нужна почта или бот Телеграма: без них отправлять некуда. Бот пишет только тем, кто уже писал ему сам. Через обычный номер WhatsApp, обычный аккаунт Телеграма или Instagram рассылки не уходят: за них блокируют. Прочитал ли человек сообщение, система не узнаёт.', later: ['mail', 'telegram'],
  parts() {
    const v = views({
      reports: [{ ...DELIVERED, roles: ['manager', 'owner'] }],
      sections: [{
        name: 'Письма клиентам', icon: 'mail', roles: ['manager', 'owner'],
        blocks: [
          { id: 'tasks', kind: 'tasks', width: 'half', title: '' }, { id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ['processes.mailing'] },
          show('may', 'half', 'Можно писать', report('base', CLIENTS, { view: 'number', period: period('all'), filter: only(is('cl_agree', 'eq', true)), measures: [amount('n', 'Клиентов')] })),
          show('done', 'half', 'Дошло за месяц', report('base', MAILINGS, { view: 'number', compare: 'prev', period: period('month'), measures: [calc('sum', 'Сообщений', 'sum', 'ml_done')] })),
          rows('list', 'Что отправляли', MAILINGS, ['ml_name', 'ml_topic', 'ml_total', 'ml_done', 'ml_failed', 'ml_share']), rows('ask', 'У кого спросить разрешение', CLIENTS, ['cl_name', 'cl_phone', 'cl_email', 'cl_last'], only(is('cl_agree', 'eq', false))),
          text('begin', '# С чего начать\n- **Люди.** На странице «Сотрудники» дайте роль «Управляющий» тому, кто разрешает рассылки. Сотрудников пока нет? Возьмите её себе.\n- **Разрешение.** Отметьте «Можно писать о новостях» у тех, кто согласился. Заявки с сайта ставят её сами, если клиент отметил это в форме.\n- **Канал.** Подключите почту в «Настройках», «Почта», или бота в «Настройках», «Телеграм». Через обычный номер или аккаунт мессенджера рассылки не уходят.\n- **Проба.** Оставьте отметку только у себя и отправьте первое письмо себе.\n\nВсё готово? Администратор может убрать этот блок.'),
        ],
      }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, inbox: INBOX, kinds: kinds('clients'), roles: roles('manager', 'owner'),
      bases: { ...CORE.bases, clients: clientBase(people), mailings: base('Рассылки', 'mail', 'Что отправляли и сколько дошло', mailings) },
      processes: {
        mailing: process({ group: 'clients', gain: 'Новость узнают все, кто разрешил писать, а лишних писем никто не получит.', name: 'Рассылка клиентам', about: 'Считает получателей, ждёт разрешения управляющего и отправляет каждому своё сообщение. После отправки видно, кому дошло.', icon: 'mail', kind: 'clients', def: letter }, bases),
        mailing_stop: process({ group: 'clients', gain: 'Просьбу не писать выполняют сразу, и жаловаться клиенту не на что.', words: 'отписаться отписка не писать новости', name: 'Клиент ответил «стоп»', about: 'Отметка «Можно писать о новостях» снимается сама, а клиент получает короткий ответ. Написал не только это? Сначала сообщение прочитает менеджер.', icon: 'circle-x', kind: 'clients', def: stop }, bases),
      },
      rights: {
        manager: { ...v.rights('manager'), inbox: 'all', bases: { clients: work, mailings: look }, kinds: { clients: run('all') } },
        owner: { ...v.rights('owner', true), inbox: 'all', caps: ['reports'], bases: { clients: keep, mailings: keep, staff: look }, kinds: { clients: lead } },
      },
    };
  },
};
