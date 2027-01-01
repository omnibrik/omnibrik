// Каталог бизнесов: у каждого шаблона полная карточка, он находится обычными словами, а мастер и настройки читают один список.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { BUSINESS_GROUPS, foundBy, LATER, searchIn, templateTexts } from '@crm/shared/config/catalog';
import type { TemplateInfo } from '@crm/shared/config/doc';
import type { Started } from '@crm/shared/process';
import { root } from '../src/config.ts';
import { BUILTIN } from '../src/modules/config/templates/index.ts';
import { QUERIES } from './catalog-words.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
let list: TemplateInfo[];
before(async () => {
  t = await testApp({ empty: true });
  list = (await t.admin.get<TemplateInfo[]>('/config/templates')).body;
});
after(() => t.close());
const find = (q: string) => searchIn(list, q, templateTexts).map((x) => x.id);

test('у каждого шаблона есть группа, слова для поиска и честная строка о том, чего нет', () => {
  assert.deepEqual(list.map((x) => x.id), BUILTIN.filter((b) => !b.hidden).map((b) => b.id));
  for (const { id, card, contents, about } of list) {
    assert.ok(card && card.group in BUSINESS_GROUPS, id);
    assert.ok(about.length > 20 && card.lacks.length > 20 && card.words.length > 5, id);
    assert.ok(card.later.every((k) => k in LATER), id);
    if (card.group === 'blank') continue;
    assert.ok(card.fits.length, id);
    // До установки видно, что появится и зачем: у ролей, баз и процессов есть пояснения.
    for (const part of ['roles', 'bases', 'processes']) {
      const c = contents.find((x) => x.part === part);
      assert.ok(c?.names.length && c.abouts?.length === c.names.length, `${id}: ${part}`);
      if (id !== 'testing-sales') assert.ok(c.abouts!.every(Boolean), `${id}: ${part} без пояснения: ${c.names.filter((_, i) => !c.abouts![i])}`);
    }
  }
  assert.deepEqual(list.filter((x) => x.card!.group === 'blank').map((x) => x.id), ['empty']);
});

test('дело находится своими словами: с окончаниями, опечатками и на другом языке', () => {
  for (const [q, id] of [
    ['ремонт телефонов', 'service_center'], ['велосипеды', 'rental'], ['магазин', 'shop'], ['букеты цветов', 'shop'], ['интернет магазин', 'shop'], ['рекламное агентство', 'agency'], ['дизайнер', 'agency'],
    ['обмен криптой', 'exchange'], ['остатки на складе', 'stock'], ['догавор', 'documents'], ['абонементы', 'client_subs'], ['самозанятый', 'solo'], ['зарплаты', 'payouts'], ['bicycle repair', 'service_center'], ['ногти', 'salon'], ['барбершоп', 'salon'], ['массаж', 'salon'], ['зубной', 'dentistry'], ['брекеты', 'dentistry'], ['клиника', 'clinic'], ['анализы', 'clinic'], ['nails', 'salon'], ['dentist', 'dentistry'], ['shop', 'shop'],
    ['ремонт квартиры', 'repair'], ['строительная бригада', 'repair'], ['кухни на заказ', 'custom_made'], ['натяжные потолки', 'custom_made'], ['сантехник', 'field_service'], ['клининг', 'field_service'], ['перевозка грузов', 'logistics'], ['moving company', 'logistics'],
    ['автосервис', 'auto'], ['шиномонтаж', 'auto'], ['автомойка', 'auto'], ['сто', 'auto'], ['ремонт холодильников', 'service_center'], ['ремонт обуви', 'service_center'], ['прокат авто', 'rental'], ['самокаты', 'rental'], ['гостиница', 'stay'], ['квартира посуточно', 'stay'], ['баня', 'stay'],
    ['auto repair', 'auto'], ['car wash', 'auto'], ['phone repair', 'service_center'], ['bike rental', 'rental'], ['hotel', 'stay'], ['vacation rental', 'stay'],
    ['продажи', 'sales'], ['воронка', 'sales'], ['лизинг', 'sales'], ['коммерческое предложение', 'sales'], ['риелтор', 'realty'], ['квартиры', 'realty'], ['застройщик', 'realty'], ['турагентство', 'travel'], ['путевки', 'travel'], ['визы', 'travel'], ['страховой агент', 'insurance'], ['автострахование', 'insurance'], ['продление лицензий', 'insurance'],
    ['бухгалтер', 'accounting'], ['айти поддержка', 'accounting'], ['охрана', 'accounting'], ['юрист', 'law'], ['адвокат', 'law'], ['наследство', 'law'], ['кадровое агентство', 'recruitment'], ['вакансии', 'recruitment'], ['няня', 'recruitment'], ['сдача в аренду', 'rent'], ['арендаторы', 'rent'], ['гаражи', 'rent'],
    ['опт', 'wholesale'], ['поставки продуктов', 'wholesale'], ['отсрочка платежа', 'wholesale'], ['свадьбы', 'events'], ['кейтеринг', 'events'], ['аниматоры', 'events'], ['фотограф', 'photo'], ['видеосъёмка', 'photo'], ['абонентская плата', 'client_subs'], ['рассылка', 'mailing'], ['акции и скидки', 'mailing'], ['маркетплейс', 'shop'], ['списание', 'stock'],
    ['distributor', 'wholesale'], ['wedding planner', 'events'], ['catering', 'events'], ['photographer', 'photo'], ['newsletter', 'mailing'], ['online store', 'shop'],
    ['bookkeeping', 'accounting'], ['law firm', 'law'], ['recruiter', 'recruitment'], ['landlord', 'rent'],
    ['sales pipeline', 'sales'], ['b2b', 'sales'], ['realtor', 'realty'], ['real estate', 'realty'], ['travel agency', 'travel'], ['tour operator', 'travel'], ['insurance broker', 'insurance'],
  ] as const) assert.ok(find(q).slice(0, 3).includes(id), `${q}: ${find(q).slice(0, 4).join(', ')}`);
  // Обычные слова на двух языках: нужное дело стоит первым, а не просто где-то в списке.
  const late = QUERIES.flatMap(([q, want]) => { const first = [want].flat(); const got = find(q); return first.every((id) => got.slice(0, first.length).includes(id)) ? [] : [`${q}: ждём ${first}, есть ${got.slice(0, 5)}`]; });
  assert.deepEqual(late, []);
  assert.deepEqual(find('абракадабра зюзя'), []);
  assert.equal(find('').length, list.length);
  // Нашлось по слову из карточки: человек видит, почему.
  const shop = list.find((x) => x.id === 'shop')!;
  assert.equal(foundBy('торты', `${shop.name} ${shop.about}`, shop.card!.fits), 'Цветы, подарки, торты на заказ');
  assert.equal(foundBy('магазин', shop.name, shop.card!.fits), null);
});

test('до установки видно, что запускают кнопкой, а что запускается само', () => {
  for (const { id, contents } of list) {
    const flows = contents.find((c) => c.part === 'processes');
    if (flows) assert.equal(flows.starts?.length, flows.names.length, id);
    assert.ok(contents.every((c) => c.part === 'processes' || !c.starts), id);
  }
  const { names, starts } = list.find((x) => x.id === 'salon')!.contents.find((c) => c.part === 'processes')!;
  const by = (s: Started) => names.filter((_, i) => starts![i] === s);
  assert.deepEqual([by('hand'), by('link'), by('self').length], [['Записать клиента'], ['Запись по ссылке'], names.length - 2]);
});

test('по-английски в карточках нет русских слов', async () => {
  const r = await t.app.inject({ url: '/api/config/templates', headers: { cookie: t.admin.cookie, 'x-crm': '1', 'x-lang': 'en' } });
  const bad = (r.json() as TemplateInfo[]).flatMap(({ card, ...x }) => [...JSON.stringify({ ...x, card: { ...card, words: '', reach: '' } }).matchAll(/[^"]*[а-яё][^"]*/gi)].map((m) => `${x.id}: ${m[0]}`));
  assert.deepEqual(bad, []);
});

test('свой шаблон приходит без карточки, а чужому человеку список закрыт', async () => {
  await t.admin.post('/config/templates', { name: 'Наш набор', pick: ['bases'] }).then((r) => assert.equal(r.status, 400));
  const p = (await t.admin.post('/config/plan', { templateId: 'solo' })).body;
  await t.admin.post('/config/apply', { templateId: 'solo', stamp: p.stamp });
  assert.equal((await t.admin.post('/config/templates', { name: 'Наш набор', pick: ['bases'] })).status, 200);
  const own = (await t.admin.get<TemplateInfo[]>('/config/templates')).body.find((x) => !x.builtin)!;
  assert.deepEqual([own.name, own.card], ['Наш набор', null]);
  const nobody = await t.user({ roles: [] });
  assert.equal((await nobody.get('/config/templates')).status, 403);
});

test('в интерфейсе нет своего списка дел: он приходит с сервера', () => {
  const welcome = readFileSync(resolve(root, 'web/src/pages/welcome/index.tsx'), 'utf8');
  for (const b of BUILTIN) assert.ok(!welcome.includes(`'${b.id}'`), b.id);
});
