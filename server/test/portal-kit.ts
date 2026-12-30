// Общее для проверок кабинета: клиенты двух фирм, процесс с внутренней частью и вход кодом.
import assert from 'node:assert/strict';
import { emptyPortal, newPortalProcess, type PortalSettings } from '@crm/shared/portal';
import { makeStep } from '@crm/shared/steps';
import { forgetLimits } from '../src/modules/engine/public.ts';
import { makeBase, ok, publish, type TestApp } from './bricks-kit.ts';
import { Browser, codeFor } from './signin-kit.ts';

export { drain, runTicks } from '../src/core/events.ts';
export * from './bricks-kit.ts';
export { Browser, codeFor, fails, fakeSender, inbox, sent } from './signin-kit.ts';
export { forgetLimits };

export const step = (kind: Parameters<typeof makeStep>[0], o: object) => ({ ...makeStep(kind), ...o }) as never;
let ip = 0;
/** У каждого свой адрес: пределы частоты проверяются отдельно. */
export const nextIp = () => `203.0.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;

export async function kit(t: TestApp) {
  const base = await makeBase(t, { Имя: { type: 'text' }, Почта: { type: 'email' }, Телефон: { type: 'phone' }, Фирма: { type: 'text' }, Заметка: { type: 'text' }, Адрес: { type: 'text' } });
  const anna = await base.add({ Имя: 'Анна', Почта: 'anna@example.com', Телефон: '+12010000001', Фирма: 'Ромашка', Заметка: 'внутренняя-заметка-анна' });
  const boris = await base.add({ Имя: 'Борис', Почта: 'boris@example.com', Фирма: ' ромашка', Заметка: 'внутренняя-заметка-борис' });
  const vera = await base.add({ Имя: 'Вера', Почта: 'vera@example.com', Фирма: 'Лютик', Заметка: 'внутренняя-заметка-вера' });
  const master = await t.user({ roles: ['lead'], name: 'Мастер Тайнов' });
  /** Заявка: клиент описывает поломку, мастер внутри пишет себестоимость и причину, потом клиент подтверждает цену. */
  const process = await publish(t, {
    start: { kind: 'button' }, title: 'Внутреннее название заявки', teams: null,
    form: [{ id: 'what', name: 'Что сломалось', type: 'text', required: true }, { id: 'photo', name: 'Фото', type: 'file' }, { id: 'who', name: 'Клиент', type: 'link', linkBaseId: base.id }],
    steps: [
      step('task', { id: 'inner', title: 'Внутренний осмотр', who: { kind: 'user', userId: master.id }, action: 'осматривает', form: [{ id: 'cost', name: 'Себестоимость', type: 'text' }, { id: 'price', name: 'Цена', type: 'text' }, { id: 'scan', name: 'Внутренний файл', type: 'file' }, { id: 'person', name: 'Мастер', type: 'user' }] }),
      step('task', { id: 'agree', title: 'Подтвердите цену', who: { kind: 'external', label: 'Клиент' }, action: 'подтверждает', form: [{ id: 'yes', name: 'Согласны?', type: 'text', required: true }] }),
      step('task', { id: 'other', title: 'Подрядчик везёт деталь', who: { kind: 'external', label: 'Подрядчик' }, action: 'везёт', form: [] }),
    ],
  });
  const settings: PortalSettings = {
    ...emptyPortal(), on: true, baseId: base.id, emailField: base.f.Почта, phoneField: base.f.Телефон, ways: ['email'], title: 'Кабинет Ромашки',
    profile: [{ id: base.f.Имя, name: '', show: 'same', edit: true }, { id: base.f.Адрес, name: 'Куда приехать', show: 'same', edit: true }, { id: base.f.Почта, name: '', show: 'same', edit: false }],
    processes: [{ ...newPortalProcess(process), name: 'Ремонт', by: 'who', cancel: true, fields: [{ id: 'what', name: 'Поломка', show: 'same' }, { id: 'photo', name: '', show: 'same' }, { id: 'price', name: '', show: 'same' }, { id: 'person', name: 'Кто чинит', show: 'same' }], states: [{ id: 'inner', name: 'Мастер смотрит' }, { id: '@done', name: 'Можно забирать' }], answers: ['agree'] }],
  };
  const save = async (patch: Partial<PortalSettings> = {}) => { Object.assign(settings, patch); await ok(t.admin.put('/settings/portal', settings)); };
  const invite = async (...ids: string[]) => { for (const id of ids) await ok(t.admin.post(`/portal-clients/${id}/invite`, {})); };
  return { base, anna, boris, vera, master, process, settings, save, invite };
}

/** Входит кодом, который пришёл на почту. */
export async function enter(t: TestApp, address: string): Promise<Browser> {
  const b = new Browser(t, { ip: nextIp() });
  await t.sql`update portal_flows set created_at = created_at - interval '2 minutes' where address = ${address}`;
  await ok(b.post('/portal/code', { way: 'email', address }));
  assert.deepEqual(await ok(b.post('/portal/enter', { code: await codeFor(address) })), { next: 'in' });
  return b;
}
export async function sendFile(t: TestApp, b: Browser, url: string, name: string, text = 'содержимое'): Promise<string> {
  const body = `--b\r\ncontent-disposition: form-data; name="file"; filename="${name}"\r\ncontent-type: text/plain\r\n\r\n${text}\r\n--b--\r\n`;
  const r = await t.app.inject({ method: 'POST', url: `/api${url}`, remoteAddress: b.ip, headers: { cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join('; '), 'x-crm': '1', 'content-type': 'multipart/form-data; boundary=b' }, payload: Buffer.from(body) });
  assert.equal(r.statusCode, 200, r.body);
  return r.json().id;
}
