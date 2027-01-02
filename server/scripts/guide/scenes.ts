// Что снимать для каждой страницы гайда. Слова к ним лежат в docs/guide/<язык>.md под тем же именем.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from '../browser.ts';
import { bring, repair, type Shop } from './demo.ts';
import type { Scene } from './shoot.ts';
import { PASSWORD, program, root } from './stand.ts';
import type { Words } from './words.ts';

/** Логотип мастерской рисует сама страница: колесо со спицами. Название система пишет рядом сама. */
const drawLogo = async (name: string) => {
  const c = Object.assign(document.createElement('canvas'), { width: 180, height: 180 });
  const g = c.getContext('2d')!;
  g.strokeStyle = '#1a1d1b';
  g.lineWidth = 11;
  g.beginPath();
  g.arc(90, 90, 72, 0, 7);
  g.stroke();
  g.lineWidth = 5;
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6;
    g.beginPath();
    g.moveTo(90 + Math.cos(a) * 14, 90 + Math.sin(a) * 14);
    g.lineTo(90 + Math.cos(a + 0.35) * 68, 90 + Math.sin(a + 0.35) * 68);
    g.stroke();
  }
  g.fillStyle = '#d9480f';
  g.beginPath();
  g.arc(90, 90, 15, 0, 7);
  g.fill();
  const png = await new Promise<Blob>((done) => c.toBlob((b) => done(b!), 'image/png'));
  const form = new FormData();
  form.append('file', new File([png], 'logo.png', { type: 'image/png' }));
  const { id } = await (await fetch('/api/files', { method: 'POST', headers: { 'x-crm': '1' }, body: form })).json();
  await fetch('/api/brand', { method: 'PUT', headers: { 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify({ name, logoId: id }) });
};
/** Задача, на которой стоит заявка мастерской. */
const taskOf = async (x: Shop, name: string): Promise<string> => `/tasks/${(await x.admin.get(`/requests/${x.requests[name]}`)).now[0].taskId}`;
export const scrollTo = (p: Page, sel: string, block: 'start' | 'center' = 'center') => p.js((q: string, b: 'start' | 'center') => { document.querySelector(q)?.scrollIntoView({ block: b }); }, sel, block);

/** Как это слово написано на экране: на английском подпись берётся из словаря системы. */
export type Say = (text: string, vars?: Record<string, string>) => string;
/** Страницы без снимков: их текст печатается как есть. */
export const PLAIN = ['parts', 'keys', 'faq', 'trouble'];

/** Ссылка клиенту на согласие с ценой. Отвеченная больше не спрашивает, поэтому при повторной съёмке нужна новая заявка. */
async function askLink(x: Shop): Promise<string> {
  const now = async () => (await x.admin.get(`/requests/${x.requests.ask}`)).now[0]?.link as string | undefined;
  if (!(await now())) {
    const [client] = await x.rows('Клиенты');
    x.requests.ask = await repair(null as never, x, await bring(x, client, 37), 37, 'ask');
    for (let i = 0; i < 50 && !(await now()); i++) await new Promise((r) => setTimeout(r, 100));
  }
  return (await now())!;
}
/** Файл, который загружают в базу: в нём нарочно есть повтор и ошибка. */
const importFile = (w: Words): string => {
  const file = resolve(root, '.verify/guide-shots/clients.csv');
  mkdirSync(resolve(file, '..'), { recursive: true });
  writeFileSync(file, `\ufeff${w.importRows.map((r) => r.join(';')).join('\r\n')}`);
  return file;
};

/** Копия стоит на этом компьютере, а на снимке нужен адрес настоящего сервера: с ним и предупреждения про домен нет. */
const realAddress = (url: string) => {
  document.querySelector('[role="dialog"] .api-note[data-kind="warn"]')?.remove();
  const walk = document.createTreeWalker(document.querySelector('[role="dialog"]')!, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) walk.currentNode.nodeValue = walk.currentNode.nodeValue!.replace(/https?:\/\/[^\s"']*\/mcp/g, url);
};
/** На пустой системе под входом написано, где лежит первый пароль. Сотрудник этого не увидит: ставим обычную подсказку. */
const usualHint = (text: string) => { document.querySelector('main form p.hint')!.textContent = text; };
async function makeCopy(x: Shop): Promise<void> {
  if ((await x.admin.get('/copy')).status !== 'ready') await x.admin.post('/copy', { rows: 'example', limit: 20 });
  for (let i = 0; i < 180; i++) {
    const { status, error } = await x.admin.get('/copy');
    if (status === 'ready') return;
    if (status === 'broken') throw new Error(`Пробная копия не создалась: ${error}`);
    await sleep(500);
  }
  throw new Error('Пробная копия создаётся дольше полутора минут');
}
/** Пример модуля из поставки, собранный в один файл. Собирается рядом: в папке примеров остались бы ключ автора и сборка. */
function packModule(name: string): string {
  const place = resolve(root, '.verify/guide-module');
  rmSync(place, { recursive: true, force: true });
  cpSync(resolve(program, 'examples/modules'), place, { recursive: true });
  const r = spawnSync(process.execPath, [resolve(program, 'server/src/modules/plugins/cli.ts'), 'pack', join(place, name)], { cwd: program, encoding: 'utf8', windowsHide: true });
  const file = existsSync(join(place, name, 'dist')) && readdirSync(join(place, name, 'dist')).find((f) => f.endsWith('.json'));
  if (!file) throw new Error(`Модуль ${name} не собрался:\n${(r.stdout + r.stderr).slice(-1500)}`);
  return join(place, name, 'dist', file);
}

export const scenes = (t: Say, w: Words): Scene[] => {
  const press = (text: string) => `button|"${t(text)}"`;
  const nav = (text: string) => `.nav-item|${t(text)}`;
  /** В «Настройках» слева ещё одно меню: на снимке оно лишнее. */
  const inside = { of: '.st-page', pad: 14 };
  const step = (text: string) => `.react-flow__node|${text}`;
  const settle = (p: Page) => p.settle(500);
  return [
    { id: 'cover', shots: [{ who: 'vera', open: (x) => `/s/${x.id('sections', t('Обзор'))}`, size: [1360, 1054] }] },
    {
      id: 'parts', shots: [
        { who: 'admin', open: '/people/roles', size: [900, 700], clip: { of: '.main .panel', pad: 0 } },
        { who: 'vera', open: (x) => `/bases/${x.id('bases', 'Велосипеды')}`, size: [900, 700], clip: { of: '.grid', pad: 0 } },
        { who: 'admin', open: (x) => `/processes/${x.id('processes', 'Ремонт')}`, size: [1360, 1000], clip: { of: ['.react-flow__node:nth-child(1)', '.react-flow__node:nth-child(3)'], pad: 26 } },
        { who: 'igor', open: '/tasks', size: [900, 700], clip: { of: '.tk-page', pad: 0 } },
      ],
    },
    // ——— Начало ———
    {
      id: 'login', empty: true, shots: [
        {
          who: 'nobody', open: '/', size: [500, 560], act: async (p) => { await p.fill('input[autocomplete="username"]', 'vera'); await p.fill('input[type="password"]', 'sova-7bhj-qbke'); await p.js(usualHint, t('Логин и временный пароль выдаёт администратор.')); },
          marks: [['input[autocomplete="username"]', 'input[type="password"]']],
        },
        {
          who: 'nobody', open: '/', size: [500, 560], act: async (p, x) => {
            await p.fill('input[autocomplete="username"]', 'admin');
            await p.fill('input[type="password"]', x.given);
            await p.key('Enter');
            await p.wait('input[autocomplete="new-password"]');
            if (await p.has('input[autocomplete="current-password"]')) await p.fill('input[autocomplete="current-password"]', x.given);
            await p.fill('input[autocomplete="new-password"]', PASSWORD);
          },
          marks: [null, 'input[autocomplete="new-password"]'],
          after: async (p, x) => {
            await p.click('button.primary');
            await p.wait('.welcome-steps', 30_000);
            await p.js(drawLogo, w.company);
            const { cookies } = await p.send('Network.getCookies');
            const own = cookies.find((c: { name: string }) => c.name === 'crm_session');
            x.admin.cookie = `${own.name}=${own.value}`;
          },
        },
      ],
    },
    {
      id: 'setup', empty: true, shots: [{
        who: 'admin', open: '/welcome', act: async (p) => {
          await p.click('.welcome-body button.primary');
          await p.click('.welcome-steps li:nth-child(3) button');
          await p.fill('.welcome-body input[type="search"]', w.business);
          await settle(p);
        },
        marks: [1, 2, 3, 4].map((n) => `.welcome-steps li:nth-child(${n})`),
      }],
    },
    {
      id: 'home', shots: [{
        who: 'igor', open: '/', size: [1120, 760],
        marks: [[nav('Главная'), nav('График смен')], '.nav button|' + t('Найти'), ['.hm-group:nth-child(1)', '.hm-group:nth-child(2)'], 'a.hm-free', '.hm-group|' + t('Объявления'), [nav('Уведомления'), '.nav-item.profile']],
      }],
    },
    {
      id: 'search', shots: [{
        who: 'vera', open: '/', size: [1120, 700], act: async (p) => { await p.key('k', { ctrl: true }); await p.wait('[role="dialog"] input'); await p.fill('[role="dialog"] input', w.clients[0].split(' ')[1]); await p.settle(700); },
        marks: [{ at: '[role="dialog"] input', side: 'right' }, { at: '[role="dialog"] [role="option"]', side: 'left' }],
      }],
    },
    // ——— Один ремонт ———
    {
      id: 'flow', shots: [{
        who: 'admin', open: (x) => `/processes/${x.id('processes', 'Ремонт')}`, size: [1240, 1000], clip: { of: '.builder', pad: 0 },
        marks: ['.react-flow__node:nth-child(1)', '.react-flow__node:nth-child(2)', '.react-flow__node:nth-child(3)', { at: 'button.plus', side: 'right' }],
      }],
    },
    {
      id: 'take', shots: [{
        who: 'lina', open: '/', size: [1120, 700], act: async (p) => {
          await p.click('.nav-start');
          await p.click('.dialog .picker button');
          await p.click(`[role="option"]|${w.clients[0]}`);
          await p.fill('.dialog textarea', w.repairs[0][0]);
        },
        marks: ['.nav-pair', '.dialog .picker', '.dialog textarea', { at: '.dialog .btn.primary', side: 'right' }],
      }],
    },
    {
      id: 'look', shots: [{
        who: 'igor', open: (x) => taskOf(x, 'look'), size: [1120, 780], act: async (p) => { if (await p.has(press('Взять'))) await p.click(press('Взять')); await settle(p); },
        marks: [{ at: '.tk-aside .tk-block', side: 'right' }, '.tk-form', { at: '.tk-due', side: 'left' }, '.talk-panel'],
      }],
    },
    {
      id: 'client', shots: [
        { who: 'nobody', phone: true, size: [390, 660], open: askLink },
        { who: 'nobody', phone: true, size: [390, 660], open: '', act: async (p) => { await p.click('button.primary'); await p.settle(900); } },
      ],
    },
    {
      id: 'result', shots: [
        { who: 'vera', open: (x) => `/bases/${x.id('bases', 'Ремонты')}`, size: [1240, 430], act: async (p) => { await p.js(() => { document.querySelector('.grid')!.scrollLeft = 480; }); await settle(p); }, clip: { of: '.base-page', pad: 0 } },
        { who: 'vera', open: '/finance/operations', size: [1240, 860], clip: { of: '.fin-list', pad: 14 } },
      ],
    },
    // ——— Сотруднику ———
    { id: 'tasks', shots: [{ who: 'igor', open: '/tasks', size: [1120, 640], marks: ['.tk-group', ...[2, 3, 4].map((n) => ({ at: `.tk-tabs button:nth-child(${n})`, side: 'corner' as const }))] }] },
    { id: 'request', shots: [{ who: 'vera', open: (x) => `/requests/${x.requests.fix}`, marks: ['.tk-state', '.talk-panel', '.tk-block|' + t('История'), { at: '.tk-aside', side: 'right' }] }] },
    {
      id: 'base', shots: [{
        who: 'vera', open: (x) => `/bases/${x.id('bases', 'Ремонты')}`, size: [1120, 780], act: (p) => p.hover('.grid-row .cell.no'),
        marks: ['.toolbar .search', { at: ['.toolbar .tool:nth-of-type(1)', '.toolbar .tool:nth-of-type(3)'], side: 'top' }, { at: ['.view-tab:nth-child(1)', '.view-tabs .icon-btn'], side: 'right' }, { at: '.grid-row .cell.no .icon-btn', side: 'left' }],
      }],
    },
    {
      id: 'card', shots: [{
        who: 'lina', open: (x) => `/bases/${x.id('bases', 'Клиенты')}`, size: [1120, 780], act: async (p) => { await p.hover('.grid-row .cell.no'); await p.click('.grid-row .cell.no .icon-btn'); await p.settle(600); },
        marks: [{ at: '.card-form', side: 'right' }, { at: ['[role="dialog"] .segmented button:nth-child(2)', '[role="dialog"] .segmented button:nth-child(3)'], side: 'corner' }, { at: '[role="dialog"] .segmented button:nth-child(4)', side: 'corner' }],
      }],
    },
    {
      id: 'boards', shots: [
        { who: 'vera', open: (x) => `/bases/${x.id('bases', 'Ремонты')}`, size: [1240, 500], act: async (p) => { await p.click(`.view-tab|${t('Доска')}`); await settle(p); }, clip: { of: '.base-page', pad: 0 } },
        { who: 'vera', open: (x) => `/bases/${x.id('bases', 'Записи на осмотр')}`, size: [1240, 500], act: async (p) => { await p.click(`.view-tab|${t('Календарь')}`); await p.click(`[role="radio"]|${t('Неделя')}`); await settle(p); }, clip: { of: '.base-page', pad: 0 } },
      ],
    },
    { id: 'company', shots: [{ who: 'vera', open: '/company/chats', size: [1120, 780], act: async (p) => { await p.click('.co-chat'); await settle(p); }, marks: [{ at: '.subnav a:nth-child(2)', side: 'corner' }, '.inbox > :nth-child(2) .talk, .inbox > :nth-child(2)', { at: '.inbox > :nth-child(2) textarea', side: 'right' }] }] },
    { id: 'knowledge', shots: [{ who: 'lina', open: '/knowledge', size: [1120, 780], act: async (p) => { await p.click(`.kb-item|${w.knowledge[0].articles[0][0]}`); await settle(p); }, marks: ['.kb-branches, .kb-scroll', { at: '.kb-search', side: 'corner' }, { at: '.kb-article', side: 'right' }] }] },
    { id: 'myshifts', shots: [{ who: 'igor', open: '/shifts/mine', marks: ['.sh-next', '.sh-month', { at: 'button.btn|' + t('Смены в календаре телефона'), side: 'right' }] }] },
    { id: 'me', shots: [{ who: 'igor', open: '/me/work', size: [1120, 800], marks: [1, 2, 3, 5].map((n) => ({ at: `.subnav a:nth-child(${n})`, side: 'corner' as const })) }] },
    {
      id: 'phone', shots: [
        { who: 'igor', phone: true, open: '/' },
        { who: 'igor', phone: true, open: (x) => taskOf(x, 'fix') },
        { who: 'vera', phone: true, open: (x) => `/s/${x.id('sections', t('Обзор'))}` },
      ],
    },
    // ——— Руководителю ———
    { id: 'overview', shots: [{ who: 'vera', open: (x) => `/s/${x.id('sections', t('Обзор'))}`, size: [1360, 1054], marks: [['.sb-grid > :nth-child(1)', '.sb-grid > :nth-child(3)'], '.sb-grid > :nth-child(4)', { at: '.sb-grid > :nth-child(5)', side: 'right' }, '.sb-grid > :nth-child(6)'] }] },
    { id: 'watch', shots: [{ who: 'vera', open: '/watch/requests', size: [1120, 780], marks: [{ at: '.subnav a:nth-child(1)', side: 'corner' }, { at: '.subnav a:nth-child(2)', side: 'corner' }, { at: 'all .main li:nth-child(2) .icon-btn', side: 'right' }] }] },
    { id: 'report', shots: [{ who: 'vera', open: (x) => `/reports/${x.id('reports', 'Ремонты по мастерам')}/edit`, marks: [{ at: '.rp-editor > :nth-child(1)', side: 'right' }, { at: '.rp-editor > :nth-child(4)', side: 'right' }, { at: '.rp-editor > :nth-child(2)', side: 'right' }, '.rp-stage-area'] }] },
    { id: 'shifts', shots: [{ who: 'vera', open: '/shifts', marks: ['.sh-palette', { at: 'button|' + t('Повторить неделю'), side: 'right' }, { at: '.sh-publish', side: 'right' }] }] },
    { id: 'time', shots: [{ who: 'vera', open: '/me/team', act: async (p) => { await p.click(`.me-tools button|"${t('Неделя')}"`); await settle(p); await p.click('.me-nav .icon-btn'); await settle(p); }, marks: ['.me-sheet', { at: `.me-tools button|${t('Одобрить всё')}`, side: 'top' }] }] },
    { id: 'motivation', shots: [{ who: 'vera', open: '/motivation/commissions', size: [1120, 700], marks: ['.mot-rule', { at: `.subnav a|${t('Уровни')}`, side: 'corner' }, { at: `.subnav a|${t('Повышения')}`, side: 'corner' }] }] },
    { id: 'finance', shots: [{ who: 'vera', open: '/finance', marks: ['.stats', '.fin-columns > :nth-child(1) .panel:last-child', { at: '.fin-columns > :nth-child(2)', side: 'right' }, { at: `.subnav a|${t('Операции')}`, side: 'corner' }] }] },
    { id: 'payroll', shots: [{ who: 'vera', open: '/finance/payroll', act: async (p) => { await p.click(`main .panel a|${t('Черновик')}`); await settle(p); }, marks: ['.pay-row', { at: `button|${t('Отправить на проверку')}`, side: 'right' }, '.steps'] }] },
    // ——— Администратору ———
    {
      id: 'person', shots: [{
        who: 'admin', open: '/people', size: [1120, 700], act: async (p) => {
          await p.click(press('Добавить сотрудника'));
          await p.fill('.dialog input.input', w.newcomer);
          await p.click('.dialog .picker button');
          await p.click(`[role="option"]|"${t('Мастер')}"`);
          await p.key('Escape');
          await p.click(`.dialog .picker button|${t('Команда')}`);
          await p.click(`[role="option"]|"${w.teams.shop}"`);
          await settle(p);
        },
        marks: [{ at: 'main .btn.primary', side: 'top' }, [`.dialog .input-field|${t('Имя')}`, `.dialog .input-field|${t('Роли')}`], [`.dialog .input-field|${t('Команда')}`, `.dialog .input-field|${t('Руководит этой командой')}`], { at: '.dialog .btn.primary', side: 'right' }],
      }],
    },
    { id: 'role', shots: [{ who: 'admin', open: (x) => `/people/roles/${x.id('roles', 'Приёмщик')}`, marks: ['.role-words', '.rights-section|' + t('Общие права'), null, 'button|' + t('Посмотреть глазами роли')] }] },
    { id: 'fields', shots: [{ who: 'admin', open: (x) => `/bases/${x.id('bases', 'Велосипеды')}/settings`, size: [1120, 800], marks: [{ at: press('Добавить поле'), side: 'right' }, '.field-list li:nth-child(6)', '.field-list li:nth-child(4)', { at: '.form-preview', side: 'right' }] }] },
    {
      id: 'import', shots: [{
        who: 'admin', open: (x) => `/bases/${x.id('bases', 'Клиенты')}`, size: [1120, 780], act: async (p) => {
          await p.click('.base-head .icon-btn');
          await p.click(`[role="menuitem"]|${t('Загрузить из Excel или CSV')}`);
          await p.upload('input[type="file"]', importFile(w));
          await p.settle(800);
        },
        marks: [{ at: '.dialog .hint', side: 'left' }, '.mapping', null],
      }],
    },
    {
      id: 'catalog', shots: [{
        who: 'admin', open: '/processes', size: [1120, 1100], act: async (p) => { await p.click(press('Создать процесс')); await p.fill('[role="dialog"] input[type="search"]', w.vacation); await settle(p); await p.click('[role="dialog"] .shelf li:nth-child(1) button'); await p.settle(900); }, clip: { of: '[role="dialog"]', pad: 0 },
        marks: ['Что будет происходить', 'Что взять из вашей системы', 'Кто запускает'].map((q) => `[role="dialog"] section|${t(q)}`),
      }],
    },
    {
      id: 'build', shots: [{
        // Шире 1240 у шагов слева есть названия. Настройки справа здесь не нужны, о них следующая страница.
        who: 'admin', open: (x) => `/processes/${x.id('processes', 'Ремонт')}`, size: [1360, 1000], act: async (p) => { await p.js(() => { document.querySelectorAll<HTMLElement>('button.plus')[2]?.click(); }); await settle(p); }, clip: { of: ['.palette', '.react-flow'], pad: 0 },
        marks: [{ at: 'button.plus[aria-expanded="true"], button.plus[data-state="open"]', side: 'left' }, '.palette section:nth-of-type(1)', '.palette section:nth-of-type(2)', ['.palette section:nth-of-type(3)', '.palette section:nth-of-type(4)']],
      }],
    },
    { id: 'step', shots: [{ who: 'admin', open: (x) => `/processes/${x.id('processes', 'Ремонт')}`, size: [1240, 1000], act: async (p) => { await p.click('.react-flow__node:nth-child(3)'); await settle(p); }, clip: { of: '.builder', pad: 0 }, marks: ['Кто делает?', 'Что нужно сделать?', 'Что заполнить?', 'К какому сроку?'].map((q) => `.side .field|${t(q)}`) }] },
    { id: 'dry', shots: [{ who: 'admin', open: (x) => `/processes/${x.id('processes', 'Ремонт')}`, size: [1240, 1000], act: async (p) => { await p.click('.top-group.end button:nth-child(2)'); await p.settle(900); }, clip: { of: '.builder', pad: 0 }, marks: [...[1, 2, 3].map((n) => ({ at: `.top-group.end button:nth-child(${n})`, side: 'top' as const }))] }] },
    { id: 'secret', shots: [{ who: 'admin', open: (x) => `/processes/${x.id('processes', 'Ремонт')}`, size: [1240, 900], act: async (p) => { await p.click(`.top [role="radio"]|${t('Кто что видит')}`); await p.settle(900); }, clip: { of: '.builder', pad: 0 }, marks: [{ at: `.top [role="radio"]|${t('Кто что видит')}`, side: 'top' }, '.sight-scroll'] }] },
    {
      id: 'menu', shots: [{
        who: 'admin', open: '/settings/menu', size: [1240, 1040], act: async (p) => { await p.click(`[aria-label="${t('Настроить: {name}', { name: t('Присмотр') })}"]`); await settle(p); }, clip: inside,
        marks: [['.mn-list > .mn-item:nth-child(1) .sb-grip', '.mn-list > .mn-item:nth-child(4) .sb-grip'], '.mn-edit', `.mn-row|${t('Мастерская')}`],
      }],
    },
    { id: 'papers', shots: [{ who: 'admin', open: (x) => `/papers/${x.id('papers', 'Счёт за ремонт')}`, size: [1240, 1010], act: async (p) => { await p.settle(3000); }, marks: ['.paper-cards', '.input-field|' + t('О чём документ'), { at: '.paper-look', side: 'right' }] }] },
    {
      id: 'outside', shots: [
        { who: 'nobody', phone: true, open: async (x) => (await x.admin.get(`/processes/${x.id('processes', 'Запись на осмотр')}/link`)).link.url },
        {
          who: 'nobody', phone: true, open: '', act: async (p) => {
            await p.fill('input.input', w.newcomer);
            await p.fill('input[type="tel"], .input-field:nth-of-type(2) input', '+1 202 555 0142');
            await p.click('.slot-days button:nth-child(2), [role="radio"]:nth-of-type(2)').catch(() => {});
          },
        },
      ],
    },
    { id: 'messengers', shots: [{ who: 'admin', open: '/settings/channels', size: [1240, 1260], clip: { of: ['#messenger-whatsapp', '#messenger-instagram'] }, marks: ['#messenger-whatsapp', '#messenger-telegram', '#messenger-instagram'] }] },
    { id: 'channels', shots: [{ who: 'admin', open: '/settings/telegram', size: [1240, 860], clip: inside, marks: ['.st-page section:nth-of-type(1)', '.st-page section:nth-of-type(2)'] }] },
    { id: 'agent', shots: [{ who: 'admin', open: '/settings/agents', size: [1240, 900], act: async (p) => { await p.click(press('Подключить')); await settle(p); await p.js(realAddress, 'https://crm.example.com/mcp'); }, clip: { of: '[role="dialog"]', pad: 0 }, marks: ['[role="dialog"] [role="radiogroup"]', '.agent-url', '[role="dialog"] .agent-steps'] }] },
    { id: 'theme', shots: [{ who: 'admin', open: '/settings/look', size: [1240, 1000], clip: inside, marks: ['section|' + t('Тема компании'), 'section|' + t('Цвет выделения'), 'section|' + t('Какие темы сотрудник может поставить себе')] }] },
    { id: 'rules', shots: [{ who: 'admin', open: '/settings/choices', size: [1240, 860], clip: inside, marks: [['.st-page input', '.choice-nav'], '.choices > *'] }] },
    { id: 'security', shots: [{ who: 'admin', open: '/settings/signin', size: [1240, 860], clip: inside, marks: ['button|' + t('Включить для администраторов'), 'section|' + t('Способы второго шага')] }] },
    {
      id: 'sandbox', shots: [{
        who: 'admin', open: async (x) => { await makeCopy(x); return '/settings/sandbox/check'; }, size: [1240, 700], clip: inside, after: async (_, x) => { await x.admin.call('DELETE', '/copy'); },
        marks: [{ at: '.copy-page .segmented button:nth-child(1)', side: 'corner' }, '.copy-part:nth-of-type(1)', '.copy-part:nth-of-type(2)', { at: '.copy-page .segmented button:nth-child(3)', side: 'corner' }],
      }],
    },
    {
      id: 'modules', shots: [{
        who: 'admin', open: '/settings/modules', size: [1240, 1000], act: async (p) => { await p.click(press('Поставить модуль')); await p.upload('input[type="file"]', packModule('stock')); await p.wait('.pm-preview'); await settle(p); }, clip: { of: '[role="dialog"]', pad: 0 },
        marks: ['.pm-head', '.pm-preview section|' + t('Что он просит разрешить'), '.pm-preview section|' + t('Что появится в системе')],
      }],
    },
    { id: 'updates', shots: [{ who: 'admin', open: async (x) => { await x.release(true); return '/settings/system'; }, size: [1240, 960], clip: inside, after: (_, x) => x.release(false), marks: ['.sys-news', '.sys-actions', '.sys-list'] }] },
  ];
};
