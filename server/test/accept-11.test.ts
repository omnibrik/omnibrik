// Приёмка, пункт 11. Создаётся новая роль, база, вид процесса и процесс по ним, без изменений в коде. Роль видит только то, что ей открыли.
// Дело выбрано такое, которого в начальном наполнении нет: прокат велосипедов.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everything } from '@crm/shared/fields';
import { add, approval, base, cap, card, decide, end, everyPage, fork, hire, mine, ok, only, openBase, openProcess, publish, request, role, shut, start, starter, task, testApp, when, work, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let bikes: { id: string; f: Record<string, string> };
let kind = '';
let rent = '';
const r = {} as Record<'master' | 'clerk', string>;
let [master, clerk, junior]: Person[] = [];
let bike = '';
before(async () => {
  t = await testApp();
});
after(() => t.close());

test('владелец создаёт роли, базу, вид и процесс: ничего готового не понадобилось', async () => {
  // Делает это не администратор, а обычный человек, которому открыли «Базы», «Процессы» и «Роли».
  const ownerRole = await role(t, 'Управляющий проката');
  for (const c of ['bases', 'processes', 'roles', 'users']) await cap(t, ownerRole, c);
  const owner = await hire(t, 'Управляющий', ['Управляющий проката']);

  [r.master, r.clerk] = [await role(t, 'Мастер', owner), await role(t, 'Прокатчик', owner)];
  bikes = await base(t, 'Велосипеды', {
    Состояние: { type: 'list', options: [{ label: 'Свободен', color: 'green' }, { label: 'В прокате', color: 'gold' }, { label: 'В ремонте', color: 'red' }] as never },
    'Цена покупки': { type: 'number' },
  }, owner);
  const { fields } = await ok(owner.get(`/bases/${bikes.id}/structure`));
  const state = Object.fromEntries(fields.find((f: any) => f.name === 'Состояние').options.map((o: any) => [o.label, o.id]));
  const at = bikes.f['Состояние'];
  kind = (await ok(owner.post('/kinds', { name: 'Прокат', icon: 'bike', color: 'teal', about: '' }))).id;
  const set = (id: string, to: string): any => ({ id, kind: 'record', op: 'update', baseId: bikes.id, target: 'ref:data.bike', filter: everything, set: [{ fieldId: at, value: { value: state[to] } }] });
  // Процесс не сделает того, чего не может его автор: пока управляющий сам не вправе менять строки, публикация не пройдёт.
  await openBase(t, ownerRole, bikes.id, { view: 'all', create: true, edit: 'all' }, owner);
  rent = await publish(t, 'Выдать велосипед', kind, {
    form: [{ id: 'bike', name: 'Велосипед', type: 'link', linkBaseId: bikes.id, required: true }, { id: 'who', name: 'Кто берёт', type: 'text', required: true }],
    title: 'Прокат: {{data.who}}',
    steps: [
      set('out', 'В прокате'),
      task('back', starter, 'принимает велосипед обратно', { form: [{ id: 'broken', name: 'Сломан', type: 'bool' }] }),
      fork('fix', 'Сломан?',
        ['Да', when('data.broken', 'eq', true), [set('repair', 'В ремонте'), approval('fixed', { kind: 'role', roleId: r.master, team: 'any' }, 'чинит и проверяет', null)]],
        ['Нет', null, []]),
      set('free', 'Свободен'), end('done', 'Велосипед снова в прокате'),
    ],
  }, owner);
  bike = await add(owner, bikes.id, { [bikes.f.Название]: 'Синий городской', [at]: state['Свободен'], [bikes.f['Цена покупки']]: 48_151 });

  // Прокатчику открыт весь вид, но не цена. Мастеру только база.
  await openBase(t, r.clerk, bikes.id, { view: 'all', hidden: [bikes.f['Цена покупки']] }, owner);
  await openProcess(t, r.clerk, kind, { start: true, watch: 'own' }, 'kind', owner);
  await openBase(t, r.master, bikes.id, { view: 'all', edit: 'all' }, owner);
  [clerk, master, junior] = [await hire(t, 'Прокатчик Коля', ['Прокатчик']), await hire(t, 'Мастер Оля', ['Мастер']), await hire(t, 'Посторонний Джун', ['junior'])];
});

test('новые роли проходят процесс целиком, база меняется вместе с ним', async () => {
  const state = async () => {
    const { row } = await ok(t.admin.get(`/rows/${bike}`));
    const { fields } = await ok(t.admin.get(`/bases/${bikes.id}`));
    return fields.find((f: any) => f.name === 'Состояние').options.find((o: any) => o.id === row.data[bikes.f['Состояние']]).label;
  };
  const id = await start(clerk, rent, { bike: [bike], who: 'Гость' });
  await t.settle();
  assert.equal(await state(), 'В прокате');
  await work(t, clerk, id, { broken: true });
  assert.equal(await state(), 'В ремонте');
  assert.equal((await mine(clerk, id)).length, 0, 'дальше работает мастер');
  const seen = await card(master, (await only(t, master, id)).id);
  assert.match(seen.requestTitle ?? (await request(master, id)).title, /Прокат: Гость/);
  await decide(t, master, id, true);
  assert.deepEqual([await state(), (await request(clerk, id)).status, (await request(clerk, id)).result], ['Свободен', 'done', 'Велосипед снова в прокате']);
});

test('каждая роль видит только то, что ей открыли', async () => {
  const names = async (who: Person) => ({
    bases: (await ok(who.get('/bases'))).bases.map((x: any) => x.name).sort(), processes: (await ok(who.get('/processes'))).map((x: any) => x.name).sort(), starts: (await ok(who.get('/directory'))).processes.filter((x: any) => x.grant.start).map((x: any) => x.name),
  });
  assert.deepEqual(await names(clerk), { bases: ['Велосипеды'], processes: ['Выдать велосипед'], starts: ['Выдать велосипед'] });
  assert.deepEqual(await names(master), { bases: ['Велосипеды'], processes: [], starts: [] });
  assert.ok(!(await names(junior)).bases.includes('Велосипеды') && !(await names(junior)).processes.includes('Выдать велосипед'), 'готовой роли новое само не открылось');
  await shut(master.post(`/processes/${rent}/start`, { data: { bike: [bike], who: 'Себе' } }));
  await shut(junior.get(`/rows/${bike}`));

  const other = await start(t.admin, rent, { bike: [bike], who: 'Чужая заявка 9042' });
  for (const [who, words] of [[clerk, ['48151', '48 151', 'Чужая заявка 9042']], [junior, ['48151', 'Синий городской', 'Чужая заявка 9042', 'Выдать велосипед']]] as [Person, string[]][]) {
    const wrong: string[] = [];
    await everyPage(t, who, [bike, bikes.id, rent, kind, other], (url, status, body) => {
      for (const w of words) if (body.includes(w)) wrong.push(`${url}: «${w}»`);
      if (status >= 500) wrong.push(`${url}: ${status}`);
    });
    assert.deepEqual(wrong, [], who.login);
  }
});
