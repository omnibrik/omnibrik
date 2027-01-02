// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// То, за что в других системах доплачивают модулями: склад, подписки и рассылка. Собрано из обычных шагов конструктора.
import type { FieldDef } from '@crm/shared/fields';
import { emptyDef, type EachStep, type Executor, type HttpStep, type ProcessDef, type Step } from '@crm/shared/process';
import type { Block } from '@crm/shared/section';
import { calc, count, is, only, period, report } from '@crm/shared/report-samples';
import { all, approval, branch, choice, condition, end, field, money, must, notify, record, ref, starter, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, ready } from '../../views/samples.ts';
import { MOVES, moves, movesBase, shelved, SOLD, STOCK_KIND } from '../recipes/goods.ts';
import { categories, good, GOODS, goods as commonGoods, goodsBase } from './common.ts';
import { ACCOUNT, base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';
import { DELIVERED, MAILINGS, mailings, TOPICS } from './letters.ts';

const def = (d: Partial<ProcessDef>): ProcessDef => ({ ...emptyDef(), ...d });
const rows = (id: string, width: Block['width'], title: string, baseId: string, columns: string[] = []): Block => ({ id, kind: 'base', width, title, baseId, view: 'table', field: null, columns, filter: only() });
const buttons = (id: string, title: string, ...processIds: string[]): Block => ({ id, kind: 'start', width: 'third', title, processIds });
const requests = (id: string, title: string, processId: string): Block => ({ id, kind: 'requests', width: 'half', title, processId, show: 'open', mine: false });
const message = (id: string, text: string): Step => ({ id, kind: 'message', text, files: [], wait: false, reply: null, due: null });
const total = (id: string, name: string, baseId: string, filter: ReturnType<typeof all>): Step => ({ id: `${id}_step`, kind: 'total', baseId, filter, op: 'count', of: null, field: field(id, name, 'number') });
const FINANCE = ['finance_view', 'finance_operate', 'reports'];

// ——— Склад ———

// Без цены продажу не посчитать, поэтому здесь она обязательна.
const goods = commonGoods({ ...good.price, ...must }, good.min, good.need);
export const stock: Builtin = {
  id: 'stock', icon: 'package', name: 'Склад: приход, продажа и остатки',
  about: 'Приход прибавляет остаток, продажа отнимает. Сколько бы человек ни продавали одновременно, остаток не уйдёт в минус: кому не хватило, увидит это сразу. Каждое утро управляющий узнаёт, что пора заказать.',
  group: 'addon', words: 'склад остатки учёт товар приход запас инвентаризация артикул списание касса прилавок', fits: ['К магазину', 'К мастерской: запчасти и расходники', 'К салону: материалы'],
  lacks: 'Один склад и одна цена: партий, сроков годности и нескольких складов здесь нет. В одной продаже один товар: заказы из нескольких позиций ведёт шаблон «Магазин и заказы». Чек покупателю печатает ваша касса.', later: ['telegram'], was: ['bases.stock_goods'],
  parts() {
    const bases = { goods, stock_moves: moves };
    const v = views({
      reports: [{ ...SOLD, roles: ['seller', 'keeper'] }],
      sections: [{
        name: 'Склад', icon: 'package', roles: ['seller', 'keeper'],
        blocks: [
          buttons('go', 'Начать', 'processes.stock_sale', 'processes.stock_back', 'processes.stock_arrival', 'processes.stock_off'),
          show('sold', 'third', 'Продано за месяц', report('base', MOVES, { view: 'number', compare: 'prev', period: period('month'), filter: only(is('mv_kind', 'eq', 'out')), measures: [calc('sum', 'Сумма', 'sum', 'mv_sum')] })),
          show('need', 'third', 'Пора заказать', report('base', GOODS, { view: 'number', period: period('all'), filter: only(is('gd_need', 'gt', 0)), measures: [count('n', 'Товаров')] })),
          rows('goods', 'full', 'Товары', GOODS), rows('moves', 'full', 'Приход и продажи', MOVES),
        ],
      }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('sales', 'refunds') },
      roles: { seller: { name: 'Продавец', color: 'blue', about: 'Продаёт и видит остатки', hireable: true }, keeper: { name: 'Управляющий складом', color: 'teal', about: 'Принимает товар и следит за запасом', hireable: true } },
      bases: { ...CORE.bases, goods: goodsBase(goods), stock_moves: movesBase() }, kinds: STOCK_KIND,
      processes: shelved(bases, { stock_sale: { gain: 'Продать больше, чем есть на складе, не получится, а деньги сразу попадают в финансы.' } }, 'stock_arrival', 'stock_sale', 'stock_back', 'stock_check', 'stock_off'),
      rights: {
        seller: { ...v.rights('seller'), bases: { goods: look, stock_moves: look }, processes: { stock_sale: run('own'), stock_back: run('own') } },
        keeper: { ...v.rights('keeper', true), caps: FINANCE, bases: { goods: work, stock_moves: look, staff: look }, kinds: { stock: lead } },
      },
    };
  },
};

// ——— Подписки ———

const subscribers: FieldDef[] = [
  field('su_name', 'Имя', 'text', must), field('su_email', 'Почта', 'email'), field('su_phone', 'Телефон', 'phone'), field('su_price', 'Цена за месяц', 'money', must), field('su_until', 'Оплачено до', 'date', must),
  field('su_status', 'Статус', 'list', { options: [choice('active', 'Действует', 'green'), choice('late', 'Не продлил', 'gold'), choice('off', 'Отказался', 'slate')] }), field('su_paid', 'Платежей', 'number'),
];
const SUBS = 'bases.subscribers';
const service = (id: string, o: Partial<HttpStep>): HttpStep => ({ id, kind: 'http', method: 'POST', url: 'https://pay.example.com/invoices', headers: [], body: '', secret: null, save: [], onError: 'stop', ...o });
export const subscriptions: Builtin = {
  id: 'subscriptions', icon: 'repeat', name: 'Подписки: напоминание, счёт и продление',
  about: 'За 3 дня до конца подписки клиент получает счёт. Пришла оплата: срок сам сдвигается на месяц, а деньги попадают в финансы. Впишите адрес своего платёжного сервиса в шаги «Запрос в сервис» и подключите почту или бота Телеграма. Через обычный номер мессенджера счёт чаще всего не уйдёт: процесс там только отвечает тем, кто писал за последние сутки.',
  group: 'addon', words: 'абонемент абонентская плата ежемесячно продление членство клуб', fits: ['Онлайн-сервис с оплатой раз в месяц', 'Клуб или сообщество', 'Абонентское обслуживание'],
  lacks: 'Своего приёма карт в системе нет: нужен платёжный сервис вашей страны. Чеки и налоги остаются за вами.', later: ['pay', 'mail', 'telegram'],
  // Новым компаниям предлагают «Подписки и абонентская плата»: он работает без платёжного сервиса и на общих клиентах.
  hidden: 'bases.subscribers',
  parts() {
    const bases = { subscribers };
    const mark = (id: string, status: string): Step => record(id, 'update', SUBS, 'source', { su_status: val(status) });
    const v = views({
      reports: [ready('money', [])],
      sections: [{
        name: 'Подписки', icon: 'repeat', roles: ['support', 'subs_lead'],
        blocks: [
          show('active', 'third', 'Действуют', report('base', SUBS, { view: 'number', period: period('all'), filter: only(is('su_status', 'eq', 'active')), measures: [count('n', 'Подписок')] })),
          show('sum', 'third', 'Приносят в месяц', report('base', SUBS, { view: 'number', period: period('all'), filter: only(is('su_status', 'eq', 'active')), measures: [calc('sum', 'Сумма', 'sum', 'su_price')] })),
          show('late', 'third', 'Не продлили', report('base', SUBS, { view: 'number', period: period('all'), filter: only(is('su_status', 'eq', 'late')), measures: [count('n', 'Подписок')] })),
          rows('list', 'full', 'Подписчики', SUBS), requests('open', 'Ждём оплату', 'processes.renewal'),
        ],
      }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, subscriptions: { name: 'Подписки', kind: 'income' } },
      roles: { support: { name: 'Поддержка', color: 'blue', about: 'Ведёт подписчиков', hireable: true }, subs_lead: { name: 'Ответственный за подписки', color: 'gold', about: 'Видит деньги и меняет процессы подписок' } },
      bases: { ...CORE.bases, subscribers: base('Подписчики', 'users', 'Кто подписан и до какого числа оплачено', subscribers) },
      inbox: { base: SUBS, phone: 'su_phone', email: 'su_email' },
      kinds: { subscriptions: { name: 'Подписки', icon: 'repeat', color: 'blue', about: 'Счета и продления' } },
      processes: {
        renewal: process({
          group: null,
          name: 'Продление подписки', about: 'Начинается сама за 3 дня до даты «Оплачено до». После оплаты дата сдвигается, и через месяц всё повторится.', icon: 'repeat', kind: 'subscriptions',
          def: def({
            start: { kind: 'date', baseId: SUBS, field: 'su_until', shift: { n: 3, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('su_status', 'eq', 'active')) }, title: 'Продление: {{row.su_name}}',
            steps: [
              service('rn_bill', { title: 'Выставить счёт', body: '{"amount": {{row.su_price}}, "order": {{req.no}}, "callback": {{step.rn_wait.url}}}', save: [{ path: 'id', field: field('rn_id', 'Номер счёта', 'text') }, { path: 'link', field: field('rn_link', 'Ссылка на оплату', 'url') }] }),
              message('rn_ask', '{{row.su_name}}, подписка действует до {{row.su_until}}. Продлить её на месяц можно здесь: {{data.rn_link}}'),
              {
                id: 'rn_wait', kind: 'answer', accept: [{ path: 'status', op: 'eq', value: 'paid' }], save: [], sign: null, due: { n: 5, unit: 'day' },
                branches: [
                  branch('rn_came', 'Ответ пришёл', null,
                    service('rn_check', { title: 'Перепроверить оплату', method: 'GET', url: 'https://pay.example.com/invoices/{{data.rn_id}}', save: [{ path: 'status', field: field('rn_state', 'Состояние счёта', 'text') }, { path: 'amount', field: field('rn_sum', 'Оплачено', 'money') }] }),
                    condition('rn_sure', 'Счёт оплачен полностью?',
                      branch('rn_yes', 'Да', all(when('data.rn_state', 'eq', 'paid'), when('data.rn_sum', 'gte', { ref: 'row.su_price' })),
                        { ...record('rn_next', 'update', SUBS, 'source', {}), set: [{ fieldId: 'su_until', value: { expr: 'плюсмесяцев({row.su_until}; 1)' } }, { fieldId: 'su_status', value: val('active') }, { fieldId: 'su_paid', op: 'add', value: val(1) }] },
                        money('rn_money', 'income', 'categories.subscriptions', ACCOUNT, ref('data.rn_sum'), 'Подписка: {{row.su_name}}'),
                        end('rn_done', 'Подписка продлена', 'ok')),
                      branch('rn_no', 'Нет', null, notify('rn_odd', role('support'), 'Оплата по счёту {{data.rn_id}} не сошлась: {{row.su_name}}'), end('rn_stop', 'Оплата не сошлась')))),
                  branch('rn_late', 'Не ответили', null, mark('rn_off', 'late'), notify('rn_tell', role('support'), '{{row.su_name}} не продлевает подписку. Позвоните и узнайте почему'), end('rn_end', 'Не продлена')),
                ],
              },
            ],
          }),
        }, bases),
      },
      rights: {
        support: { ...v.rights('support'), inbox: 'all', bases: { subscribers: work }, kinds: { subscriptions: run('all') } },
        subs_lead: { ...v.rights('subs_lead', true), inbox: 'all', caps: FINANCE, bases: { subscribers: keep, staff: look }, kinds: { subscriptions: lead } },
      },
    };
  },
};

// ——— Рассылка ———

const readers: FieldDef[] = [
  field('rd_name', 'Имя', 'text', must), field('rd_email', 'Почта', 'email'), field('rd_phone', 'Телефон', 'phone'), field('rd_agree', 'Согласие на рассылку', 'bool'),
  field('rd_topics', 'О чём писать', 'multi', { options: TOPICS, showWhen: all(when('rd_agree', 'eq', true)) }), field('rd_last', 'Последнее письмо', 'date'),
];
const READERS = 'bases.readers';
export const newsletter: Builtin = {
  id: 'newsletter', icon: 'mail', name: 'Рассылка по условию с отчётом',
  about: 'Письмо уходит только тем, кто согласился и выбрал тему, каждому со своим именем. Перед отправкой видно, сколько человек его получит, а после: кому дошло и кому нет. Подключите почту или бота Телеграма: через обычный номер или аккаунт мессенджера рассылки не уходят.',
  group: 'addon', words: 'письма рассылка новости акции скидки маркетинг', fits: ['Новости и акции для клиентов', 'Приглашения на встречи'],
  lacks: 'Писать можно только тем, кто согласился. Открыл ли человек письмо, система не узнаёт.', later: ['mail', 'telegram'],
  // Новым компаниям предлагают «Рассылка клиентам»: она пишет общим клиентам, а не отдельным получателям.
  hidden: 'bases.readers',
  parts() {
    const bases = { readers, mailings };
    const fits = all(when('rd_agree', 'eq', true), when('rd_topics', 'has', { ref: 'data.nl_topic' }));
    const send: EachStep = {
      id: 'nl_all', kind: 'each', title: 'Отправить каждому получателю', baseId: READERS, filter: fits, order: 'old', limit: 10_000, sum: null,
      branches: [branch('nl_one', 'Каждому получателю', null,
        message('nl_send', '{{step.nl_all.rd_name}}, здравствуйте!\n\n{{data.nl_text}}'),
        record('nl_mark', 'update', READERS, 'step:nl_all', { rd_last: ref('today') }))],
    };
    const editor: Executor = role('mail_lead');
    const v = views({
      reports: [{ ...DELIVERED, roles: ['editor', 'mail_lead'] }],
      sections: [{
        name: 'Рассылки', icon: 'mail', roles: ['editor', 'mail_lead'],
        blocks: [
          buttons('go', 'Начать', 'processes.newsletter'),
          show('people', 'third', 'Согласились получать', report('base', READERS, { view: 'number', period: period('all'), filter: only(is('rd_agree', 'eq', true)), measures: [count('n', 'Человек')] })),
          show('done', 'third', 'Писем за месяц', report('base', MAILINGS, { view: 'number', compare: 'prev', period: period('month'), measures: [calc('sum', 'Дошло', 'sum', 'ml_done')] })),
          rows('list', 'full', 'Что отправляли', MAILINGS, ['ml_name', 'ml_topic', 'ml_total', 'ml_done', 'ml_failed', 'ml_share']), requests('open', 'Отправляются сейчас', 'processes.newsletter'),
        ],
      }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      roles: { editor: { name: 'Редактор рассылок', color: 'violet', about: 'Пишет письма', hireable: true }, mail_lead: { name: 'Главный редактор', color: 'gold', about: 'Разрешает отправку' } },
      bases: { ...CORE.bases, readers: base('Получатели', 'users', 'Кому и о чём можно писать', readers), mailings: base('Рассылки', 'mail', 'Что отправляли и сколько дошло', mailings) },
      inbox: { base: READERS, phone: 'rd_phone', email: 'rd_email' },
      kinds: { mailings: { name: 'Рассылки', icon: 'mail', color: 'violet', about: 'Письма получателям' } },
      processes: {
        newsletter: process({
          group: null, name: 'Рассылка', about: 'Считает получателей, ждёт разрешения и отправляет каждому своё письмо.', icon: 'mail', kind: 'mailings',
          def: def({
            title: 'Рассылка: {{data.nl_name}}', form: [field('nl_name', 'Тема⟨письма⟩', 'text', must), field('nl_topic', 'О чём', 'list', { ...must, options: TOPICS, hint: 'Письмо получат те, кто выбрал эту тему' }), field('nl_text', 'Текст письма', 'long', must)],
            steps: [
              total('nl_count', 'Получателей', READERS, fits),
              condition('nl_any', 'Есть кому писать?', branch('nl_yes', 'Да', all(when('data.nl_count', 'gt', 0))), branch('nl_no', 'Нет', null, end('nl_empty', 'Получателей нет'))),
              approval('nl_ok', editor, 'разрешает отправить «{{data.nl_name}}», получателей: {{data.nl_count}}', workdays(1)),
              send,
              record('nl_report', 'create', MAILINGS, 'source', { ml_name: ref('data.nl_name'), ml_topic: ref('data.nl_topic'), ml_text: ref('data.nl_text'), ml_total: ref('step.nl_all.@total'), ml_done: ref('step.nl_all.@done'), ml_failed: ref('step.nl_all.@failed') }),
              notify('nl_tell', starter, 'Рассылка «{{data.nl_name}}» закончена. Дошло: {{step.nl_all.@done}}, не дошло: {{step.nl_all.@failed}}'),
            ],
          }),
        }, bases),
      },
      rights: {
        editor: { ...v.rights('editor'), bases: { readers: work, mailings: look }, kinds: { mailings: run('all') } },
        mail_lead: { ...v.rights('mail_lead', true), inbox: 'all', caps: ['reports'], bases: { readers: keep, mailings: keep, staff: look }, kinds: { mailings: lead } },
      },
    };
  },
};
