// Собирает гайд со снимками: npm run guide [ru|en]
//   --keep            оставить копию системы поднятой: следующий запуск снимет заново быстро
//   --only login,home переснять только эти страницы
//   --text            ничего не снимать, только собрать PDF с новым текстом
//   --empty           снять только вход и мастер первой настройки, на своей пустой копии
//   --stop            убрать копию, которую оставили с --keep
// Снимает настоящую систему: поднимает свою копию, проходит мастер первого входа, наполняет выдуманную мастерскую и открывает страницы.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { addWords, isLang, langFrom, tr, type Lang } from '@crm/shared/i18n';
import { openBrowser } from '../browser.ts';
import { bookHtml, readGuide, SHEET, url, type Frame } from './book.ts';
import { fillBases, fillLife, fillWork, openShop, readShop, type Shop } from './demo.ts';
import { PLAIN, scenes as scenesFor } from './scenes.ts';
import { Camera, shotsDir, type Who } from './shoot.ts';
import { WORDS } from './words.ts';
import { closeStand, joinStand, openStand, PASSWORD, program, root, type Person, type Stand } from './stand.ts';

const args = process.argv.slice(2);
const lang = (args.find(isLang) ?? 'ru') as Lang;
const empty = args.includes('--empty');
const port = Number(process.env.CRM_GUIDE_PORT ?? (lang === 'ru' ? 4640 : 4641)) + (empty ? 10 : 0);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;
const began = Date.now();
const say = (text: string) => console.log(`${((Date.now() - began) / 1000).toFixed(0).padStart(4)} с  ${text}`);

if (args.includes('--stop')) {
  await closeStand(lang, port);
  process.exit(0);
}
if (lang !== 'ru') addWords(lang, JSON.parse(readFileSync(resolve(root, `shared/src/lang/${lang}.json`), 'utf8')));
langFrom(() => lang);
const words = WORDS[lang];
const SCENES = scenesFor(tr, words);
const framesFile = join(shotsDir(lang), 'frames.json');
const frames = new Map<string, Frame[]>(existsSync(framesFile) ? Object.entries(JSON.parse(readFileSync(framesFile, 'utf8'))) : []);
const browser = await openBrowser({ scale: 2, lang: lang === 'ru' ? 'ru-RU' : 'en-US' });
let stand: Stand | null = null;
let failed = false;
try {
  if (!args.includes('--text')) {
    if (!existsSync(resolve(program, 'web/dist/index.html'))) throw new Error('Сначала соберите интерфейс: npm run build');
    stand = await joinStand(lang, port);
    const fresh = !stand;
    if (stand) say('копия уже поднята');
    else {
      stand = await openStand(lang, port, args.includes('--keep'));
      say('копия поднята');
    }
    const scenes = SCENES.filter((s) => !only || only.includes(s.id));
    const admin = stand.person('admin');
    const people = new Map<Who, Person>([['admin', admin]]);
    const camera = new Camera(stand, browser, people);
    const shoot = async (list: typeof SCENES, x: Shop) => {
      for (const scene of list) {
        try {
          frames.set(scene.id, await camera.take(scene, x));
          writeFileSync(framesFile, JSON.stringify(Object.fromEntries(frames), null, 1));
        } catch (e) {
          failed = true;
          say(`не снято: ${scene.id}: ${(e as Error).message.slice(0, 500)}`);
        }
      }
    };
    // Вход и мастер проходит сам снимок: как новый владелец.
    if (fresh) await shoot(scenes.filter((s) => s.empty), { words, given: stand.given, admin } as Shop);
    if (!empty) {
      const requests = join(shotsDir(lang), 'requests.json');
      let shop: Shop;
      if (fresh) {
        await admin.enter(PASSWORD).catch(() => admin.enter(stand!.given));
        shop = await openShop(stand, admin, words);
        const rows = await fillBases(shop);
        await fillWork(stand, shop, rows);
        say('работа за два месяца прошла');
        await fillLife(stand, shop);
        writeFileSync(requests, JSON.stringify(shop.requests));
      } else {
        await admin.enter(PASSWORD);
        shop = await readShop(stand, admin, words);
        Object.assign(shop.requests, JSON.parse(readFileSync(requests, 'utf8')));
      }
      for (const [name, p] of Object.entries(shop.people)) people.set(name as Who, p);
      // Напоминание об учёте времени и счётчики уведомлений на снимках ни к чему.
      for (const p of people.values()) { await p.post('/time/known'); await p.post('/notifications/read'); }
      say('мастерская готова');
      await shoot(scenes.filter((s) => !s.empty), shop);
    }
    say(`снято страниц: ${scenes.length}`);
    for (const p of camera.problems) { failed = true; say(p); }
  }

  const guide = readGuide(lang, (id) => PLAIN.includes(id));
  for (const s of SCENES) if (s.id !== 'cover' && !guide.pages.some((p) => p.id === s.id)) say(`нет текста: ${s.id}`);
  const html = join(shotsDir(lang), 'guide.html');
  mkdirSync(shotsDir(lang), { recursive: true });
  writeFileSync(html, bookHtml(lang, guide, frames, lang === 'ru' ? { contents: 'Содержание', page: 'стр.', version: 'Версия' } : { contents: 'Contents', page: 'p.', version: 'Version' }));
  const page = await browser.page({ width: SHEET.width, height: SHEET.height });
  await page.go(url(html));
  await page.js('document.fonts.ready.then(() => 1)');
  // Текст, который не поместился на лист, на печати молча обрежется.
  const over = await page.js<string[]>(() => [...document.querySelectorAll('.words, .prose, .list')].filter((e) => e.scrollHeight > e.clientHeight + 2 || e.getBoundingClientRect().bottom > e.closest('.sheet')!.getBoundingClientRect().bottom - 20 || e.scrollWidth > e.clientWidth + 2).map((e) => e.closest('.sheet')!.id || 'cover'));
  for (const id of over) { failed = true; say(`не помещается текст: ${id}`); }
  const file = resolve(root, `guide-${lang}.pdf`);
  writeFileSync(file, await page.pdf());
  say(`готово: ${file}, листов ${guide.pages.length + 2}, ${(readFileSync(file).length / 1048576).toFixed(1)} МБ`);
} catch (e) {
  failed = true;
  say(String((e as Error).stack).slice(0, 2500));
} finally {
  await browser.close();
  await stand?.stop();
}
process.exit(failed ? 1 : 0);
