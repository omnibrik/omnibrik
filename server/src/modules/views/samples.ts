// Готовые отчёты и разделы для начального наполнения и шаблонов. Одни и те же данные: ids даёт либо настоящие id, либо адреса документа.
import { tr } from '@crm/shared/i18n';
import { trDeep } from '@crm/shared/translate';
import type { Block } from '@crm/shared/section';
import { by, calc, commonSamples, count, is, only, period, report, teamsBlocks, type ReportSample } from '@crm/shared/report-samples';
import type { ReportConfig } from '@crm/shared/report';
import type { Db } from '../../db.ts';

export interface SampleReport {
  name: string;
  about: string;
  config: ReportConfig;
  /** Ключи ролей, которым открыт. Финдиректору компании открыты все. */
  roles: string[];
}
export interface SampleSection {
  name: string;
  icon: string;
  blocks: Block[];
  roles: string[];
}
type Of = { process: (key: string) => string; base: (key: string) => string };

const common = (id: string): ReportSample => commonSamples().find((s) => s.id === id)!;
export const ready = (id: string, roles: string[]): SampleReport => ({ name: common(id).name, about: common(id).about, config: common(id).config, roles });
export const own = (id: string, width: Block['width'], title: string, config: ReportConfig): Block => ({ id, kind: 'report', width, title, reportId: null, config });
export const text = (id: string, value: string, width: Block['width'] = 'full'): Block => ({ id, kind: 'text', width, title: '', text: value });

const done = only(is('status', 'eq', 'done'));

/** Компания с командами: отчёты и разделы «Команды» и «Отдел продаж». */
export function companyViews({ process, base }: Of): { reports: SampleReport[]; sections: SampleSection[] } {
  const sale = process('digital_sale');
  const sold = (kind: 'week' | 'month', more: Partial<ReportConfig>): ReportConfig => report('requests', sale, { period: period(kind, 'finished'), filter: done, ...more });
  const plan = sold('month', {
    view: 'rating', compare: 'prev', groups: [by('team')], measures: [count('sold', tr('Продажи')), calc('sum', tr('На сумму'), 'sum', 'row.ord_amount')],
    goal: { measure: 'sold', per: 'month', plan: [{ key: '*', from: '2020-01-01', value: 30 }] },
  });
  const funnel = report('requests', sale, { view: 'funnel', funnel: { field: 'step', stages: ['sl_check', 'sl_send', '@done'] } });
  return {
    reports: [
      ready('people', ['lead']), ready('teams', ['lead']), ready('processes', ['lead']), ready('steps', ['lead']), ready('issued', ['lead']), ready('money', []), ready('expenses', []), ready('compare', []), ready('pivot', []),
      { name: tr('Воронка продаж'), about: tr('Сколько заказов дошло до оплаты, отправки и конца, и где они теряются'), config: funnel, roles: ['lead', 'sales'] },
      { name: tr('План и факт продаж'), about: tr('Сколько продала каждая команда, сколько осталось до цели и как изменилось к прошлому месяцу. Цель меняется в настройках отчёта'), config: plan, roles: ['lead'] },
    ],
    sections: [
      {
        name: tr('Команды'), icon: 'target', roles: ['lead'], blocks: teamsBlocks(),
      },
      {
        name: tr('Отдел продаж'), icon: 'shopping-cart', roles: ['lead', 'sales'],
        blocks: [
          own('sold', 'third', tr('Продано за месяц'), sold('month', { view: 'number', compare: 'prev', measures: [count('n', tr('Продажи'))] })),
          own('sum', 'third', tr('На сумму'), sold('month', { view: 'number', compare: 'prev', measures: [calc('sum', tr('Сумма'), 'sum', 'row.ord_amount')] })),
          own('open', 'third', tr('Заказов в работе'), report('requests', sale, { view: 'number', period: period('all'), filter: only(is('status', 'in', ['active', 'error'])), measures: [count('n', tr('В работе'))] })),
          own('plan', 'half', tr('План и факт'), plan), own('funnel', 'half', tr('Воронка'), funnel),
          own('days', 'full', tr('Продажи по дням'), sold('month', { view: 'line', compare: 'prev', groups: [by('finished', 'day')], measures: [count('n', tr('Продажи'))] })),
          { id: 'add', kind: 'form', width: 'half', title: tr('Новый заказ'), baseId: base('orders'), fields: ['ord_buyer', 'ord_type', 'ord_amount', 'ord_currency', 'ord_contact'] },
          { id: 'list', kind: 'requests', width: 'half', title: tr('Заказы в работе'), processId: sale, show: 'open', mine: false },
        ],
      },
    ],
  };
}

/** Наполнение без шаблона: те же записи прямо в таблицы. */
export async function seedViews(db: Db): Promise<void> {
  const ids = async (table: 'processes' | 'bases' | 'roles') => new Map((await db<{ id: string; key: string }[]>`select id, key from ${db(table)} where key is not null`).map((r) => [r.key, r.id]));
  const [processes, bases, roles] = [await ids('processes'), await ids('bases'), await ids('roles')];
  const { reports, sections } = trDeep(companyViews({ process: (k) => processes.get(k)!, base: (k) => bases.get(k)! }));
  const open = async (object: string, objectId: string, list: string[]) => { for (const r of list) await db`insert into grants (role_id, object, object_id, rights) values (${roles.get(r)!}, ${object}, ${objectId}, '{"view":true}')`; };
  for (const [i, r] of reports.entries()) {
    const [{ id }] = await db`insert into reports (name, about, config, created_at) values (${r.name}, ${r.about}, ${db.json(r.config as never)}, now() + make_interval(secs => ${i / 1000})) returning id`;
    await open('report', id, r.roles);
  }
  for (const [position, s] of sections.entries()) {
    const [{ id }] = await db`insert into sections (name, icon, layout, position) values (${s.name}, ${s.icon}, ${db.json({ version: 1, blocks: s.blocks } as never)}, ${position}) returning id`;
    await open('section', id, s.roles);
  }
  for (const object of ['report', 'section']) await open(object, '*', EVERYTHING);
}
/** Кому в компании открыты все отчёты и разделы. */
export const EVERYTHING = ['findir'];
