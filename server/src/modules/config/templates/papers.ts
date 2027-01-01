// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Заказы с позициями и документы к ним: счёт, акт, договор с согласием по ссылке, этикетка.
import type { FieldDef } from '@crm/shared/fields';
import { PAPER_SAMPLES, type SampleId } from '@crm/shared/paper-samples';
import { emptyDef, type PaperStep } from '@crm/shared/process';
import type { Block } from '@crm/shared/section';
import { count, only, report } from '@crm/shared/report-samples';
import { all, branch, choice, condition, field, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show } from '../../views/samples.ts';
import { client, CLIENTS, clients as commonClients, INBOX } from './common.ts';
import { base, CORE, keep, lead, look, process, run, views, work, type Builtin } from './kit.ts';
import { samplePapers } from './paperwork.ts';

const clients = commonClients(client.tax, client.address);
const orders: FieldDef[] = [
  field('do_name', 'Заказ', 'text', must), field('do_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('do_date', 'Дата', 'date'),
  field('do_status', 'Статус', 'list', { options: [choice('new', 'Новый', 'slate'), choice('agreed', 'Договор согласован', 'green'), choice('refused', 'Клиент отказался', 'red')] }), field('do_files', 'Договор', 'file'),
];
const items: FieldDef[] = [
  field('di_name', 'Товар или услуга', 'text', must), field('di_order', 'Заказ', 'link', { ...must, linkBaseId: 'bases.doc_orders' }), field('di_count', 'Количество', 'number', must), field('di_price', 'Цена', 'money', must),
  field('di_sum', 'Сумма', 'formula', { resultType: 'money', expr: '{di_count} * {di_price}' }),
];
const bases: Record<string, { name: string; icon: string; about: string; fields: FieldDef[] }> = {
  clients: { name: 'Клиенты', icon: 'users', about: 'Кто заказывает. Реквизиты попадают в документы', fields: clients }, doc_orders: { name: 'Заказы', icon: 'shopping-cart', about: 'Документы создают кнопкой в карточке заказа', fields: orders },
  doc_items: { name: 'Позиции заказов', icon: 'list-checks', about: 'Из них собирается таблица документа', fields: items },
};
const ORDERS = 'bases.doc_orders';
/** Те же готовые шаблоны, что предлагает раздел «Шаблоны документов». Внутрь других шаблонов бизнеса их берут той же функцией. */
const paper = (id: SampleId) => { const { name, about } = PAPER_SAMPLES.find((x) => x.id === id)!; return { [`doc_${id}`]: { sample: id, name, about } }; };

const rows = (id: string, title: string, baseId: string): Block => ({ id, kind: 'base', width: 'full', title, baseId, view: 'table', field: null, columns: [], filter: only() });
export const documents: Builtin = {
  id: 'documents', icon: 'file-text', name: 'Заказы и документы',
  about: 'Счёт, акт, договор и этикетка с QR из карточки заказа, в PDF и Word. Договор можно отправить клиенту по личной ссылке: он вводит код из письма и отвечает, согласен ли. Для кодов подключите почту или SMS.',
  group: 'addon', words: 'счёт акт договор накладная этикетка печать подпись pdf word', fits: ['К любому делу, где нужны счета и договоры', 'Консультации и услуги компаниям', 'Бухгалтер на аутсорсе'],
  lacks: 'Это обычные образцы документов. Обязательные формы и налоги своей страны вы вписываете сами, а важный договор сначала покажите юристу. В магазине, опте и праздниках счёт и договор уже есть внутри, второй раз их ставить не нужно.', later: ['mail', 'sms'], was: ['bases.doc_clients'],
  parts() {
    const v = views({
      reports: [],
      sections: [{
        name: 'Заказы', icon: 'shopping-cart', roles: ['doc_manager'],
        blocks: [
          { id: 'go', kind: 'start', width: 'half', title: 'Начать', processIds: ['processes.doc_contract'] }, show('new', 'half', 'Заказов за месяц', report('base', ORDERS, { view: 'number', compare: 'prev', measures: [count('n', 'Заказов')] })),
          rows('orders', 'Заказы', ORDERS), rows('items', 'Позиции', 'bases.doc_items'),
        ],
      }],
    });
    const contract: PaperStep = {
      id: 'dk_paper', kind: 'paper', paperId: 'papers.doc_contract', row: 'data.dk_order', format: 'pdf', field: field('dk_file', 'Договор', 'file'), rowField: 'do_files', consent: { to: ref('data.dk_email'), due: { n: 5, unit: 'day' } },
      branches: [
        branch('dk_yes', 'Согласен', null, record('dk_agreed', 'update', ORDERS, 'ref:data.dk_order', { do_status: val('agreed') }), notify('dk_good', starter, 'Клиент согласился с договором № {{step.dk_paper.number}}')),
        // Не открыл письмо за пять дней: это ещё не отказ, и заказ остаётся в силе.
        branch('dk_no', 'Не согласился', null, condition('dk_said', 'Клиент ответил?',
          branch('dk_said_no', 'Нет', all(when('step.dk_paper.answered', 'eq', false)), task('dk_call', starter, 'звонит клиенту: ответа на договор № {{step.dk_paper.number}} нет. {{data.dk_order}}', workdays(1), [field('dk_talk', 'Что ответил клиент', 'text', { hint: 'Нужна новая ссылка? Запустите «Договор с клиентом» ещё раз' })], { late: 'lead' })),
          branch('dk_said_yes', 'Да', null, record('dk_refused', 'update', ORDERS, 'ref:data.dk_order', { do_status: val('refused') }), notify('dk_bad', starter, 'Клиент не согласился с договором № {{step.dk_paper.number}}')))),
      ],
    };
    const own = Object.fromEntries(Object.entries(bases).map(([key, b]) => [key, base(b.name, b.icon, b.about, b.fields)]));
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      roles: { doc_manager: { name: 'Менеджер по документам', color: 'blue', about: 'Ведёт заказы и делает документы', hireable: true }, doc_lead: { name: 'Ответственный за документы', color: 'gold', about: 'Видит все заказы и документы', hireable: true } },
      bases: { ...CORE.bases, ...own },
      inbox: INBOX,
      papers: samplePapers({ source: ORDERS, bases }, { ...paper('invoice'), ...paper('act'), ...paper('contract'), ...paper('label') }),
      kinds: { doc_sales: { name: 'Договоры с клиентами', icon: 'handshake', color: 'blue', about: 'Договоры и заказы' } },
      processes: {
        doc_contract: process({
          group: 'papers', gain: 'Договор готов за минуту, а ответ клиента сохраняется вместе с датой и кодом.',
          name: 'Договор с клиентом', about: 'Делает договор по заказу, отправляет клиенту ссылку и ждёт его ответа пять дней.', icon: 'file-text', kind: 'doc_sales',
          def: { ...emptyDef(), title: 'Договор: {{data.dk_order}}', form: [field('dk_order', 'Заказ', 'link', { ...must, linkBaseId: ORDERS }), field('dk_email', 'Почта клиента', 'email', { ...must, hint: 'Сюда придёт ссылка и код' })], steps: [contract] },
        }, Object.fromEntries(Object.entries(bases).map(([key, b]) => [key, b.fields]))),
      },
      rights: {
        doc_manager: { ...v.rights('doc_manager'), bases: { clients: work, doc_orders: work, doc_items: keep }, processes: { doc_contract: run('own') } },
        doc_lead: { ...v.rights('doc_lead', true), caps: ['reports'], bases: { clients: keep, doc_orders: keep, doc_items: keep, staff: look }, kinds: { doc_sales: lead } },
      },
    };
  },
};
