// Небольшая компания, которую целиком собирает ИИ-агент настоящим клиентом MCP: настройка, процессы, люди. Всё, что названо в примерах операций, в ней есть.
import assert from 'node:assert/strict';
import type { AgentClient, TestApp } from './agent-kit.ts';

export const COMPANY = {
  parts: {
    brand: { name: 'Проверка' },
    currencies: { USD: {}, EUR: {} },
    money: { currency: 'EUR' },
    teams: { prodazhi: { name: 'Продажи' } },
    kinds: { Продажи: {} },
    roles: { menedzher: { name: 'Менеджер', color: 'blue' } },
    accounts: { kassa: { name: 'Касса', kind: 'cash', currency: 'EUR' } },
    categories: { arenda: { name: 'Аренда', kind: 'expense' } },
    paySchemes: { pochasovaya: { name: 'Почасовая', monthly: false, hourly: true, hourRate: 10 } },
    gradeLines: { prodazhi: { name: 'Продажи', role: 'roles.Менеджер' } },
    grades: { midl: { name: 'Мидл', line: 'gradeLines.prodazhi' } },
    bases: {
      klienty: { name: 'Клиенты', title: 'Название', fields: { Название: { type: 'text' }, Имя: { type: 'text' }, Телефон: { type: 'phone', mask: 4 }, Почта: { type: 'email' }, Файлы: { type: 'file' } } },
      lidy: { name: 'Лиды', fields: { Имя: { type: 'text' }, Статус: { type: 'list', options: ['Новый', 'Готов'] } } },
      zapisi: { name: 'Записи', fields: { Имя: { type: 'text' }, Время: { type: 'datetime', slot: { minutes: 60, ahead: 30, notice: 0 } } } },
      sklad: { name: 'Склад', fields: { Товар: { type: 'text' } } },
    },
    calculators: { dostavka: { name: 'Стоимость доставки', fields: [{ id: 'summa', name: 'Сумма', type: 'number' }], lines: [{ id: 'itog', name: 'Итог', type: 'number', expr: '{summa} * 2', show: 'big' }] } },
    papers: { schet: { name: 'Счёт', source: { kind: 'base', baseId: 'bases.klienty' }, title: 'Счёт {{doc.no}}', formats: ['pdf'], number: { mask: '{no}', digits: 3, yearly: false }, blocks: [{ id: 'h', kind: 'heading', text: 'Счёт № {{doc.no}}', size: 'big', align: 'left' }] } },
    reports: { prodazhi_mes: { name: 'Продажи за месяц', config: { source: 'base', of: 'bases.klienty', period: { field: null, kind: 'month' }, measures: [{ id: 'n', name: 'Клиентов', fn: 'count' }], view: 'number' } } },
    webhooks: { sait: { name: 'Сайт', url: 'https://example.com/hooks', events: ['row.created'], bases: ['bases.zapisi'] } },
    knowledge: { pravila: { name: 'Правила', writers: { everyone: true } } },
    articles: { otpusk: { name: 'Отпуск', section: 'knowledge.pravila', text: 'Как оформить отпуск: выберите даты.' } },
    shiftKinds: { den: { name: 'День', from: '09:00', to: '18:00', rest: 60 } },
    inbox: { base: 'bases.klienty', phone: 'telefon', email: 'pochta' },
    worktime: { shifts: true },
    portal: { on: true, base: 'bases.klienty', email: 'pochta' },
    rights: {
      menedzher: {
        bases: { klienty: { view: 'all', create: true, edit: 'all' }, lidy: { view: 'all', create: true, edit: 'all' }, zapisi: { view: 'all', create: true, edit: 'all' } },
        kinds: { Продажи: { start: true, watch: 'all' } }, inbox: 'all', calculators: { dostavka: { view: true } }, reports: { prodazhi_mes: { view: true } },
      },
    },
  },
};
const PROCESSES = [
  { name: 'Напоминание об оплате', kind: 'Продажи', def: { start: { kind: 'row', baseId: 'Лиды', on: 'create' }, steps: [{ id: 'napomnit', kind: 'task', who: 'Менеджер', action: 'напоминает об оплате' }] } },
  { name: 'Оплата счёта', kind: 'Продажи', def: { start: 'button', form: [{ name: 'Сумма', type: 'money' }], steps: [{ id: 'proverka', kind: 'approval', who: { kind: 'role', roleId: 'Менеджер', team: 'any' }, action: 'проверяет счёт' }] } },
  { name: 'Заявка с сайта', kind: 'Продажи', def: { start: 'link', form: [{ name: 'Имя', type: 'text' }], steps: [{ id: 'otvet', kind: 'task', who: { kind: 'role', roleId: 'Менеджер', team: 'any' }, action: 'отвечает' }] } },
  { name: 'Новая заявка', kind: 'Продажи', def: { start: 'button', form: [{ name: 'Что нужно', type: 'text' }, { name: 'Телефон', type: 'phone', mask: 4 }], steps: [{ id: 'delo', kind: 'task', who: 'starter', action: 'делает', form: [{ name: 'Итог', type: 'text' }] }] } },
  { name: 'Обзвон', kind: 'Продажи', def: { start: 'button', steps: [{ id: 'lidy', kind: 'issue', baseId: 'Лиды', who: 'starter', perTake: 2, editable: ['Статус'] }] } },
];

/** people: false оставляет одну настройку, без сотрудников и строк. */
export async function buildCompany(t: TestApp, a: AgentClient, o: { people?: boolean } = {}): Promise<void> {
  await a.ok('apply_config', { doc: COMPANY });
  for (const p of PROCESSES) {
    const made = await a.ok('create_process', p);
    assert.deepEqual(made.issues.filter((i: any) => !i.warning), [], `${p.name}: ${JSON.stringify(made.issues)}`);
    await a.ok('publish_process', { process: made.key, rev: made.rev });
  }
  if (o.people === false) return;
  for (const name of ['Анна', 'Иван', 'Пётр', 'Борис', 'Вера']) await a.ok('write', { operation: 'people.create', input: { name, roles: ['Менеджер'], team: 'Продажи', skip_process: true } });
  for (const base of ['Клиенты', 'Лиды', 'Записи']) {
    await a.ok('write', { operation: 'rows.create', input: { base, items: Array.from({ length: 16 }, (_, i) => ({ fields: { Имя: `Человек ${i + 1}`, ...(base === 'Клиенты' ? { Телефон: `+1 202 555 02 ${String(i + 10)}`, Почта: `client${i + 1}@example.com` } : {}) } })) } });
  }
  await t.settle();
}
