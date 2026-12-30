// Какую версию выпускаем. Номер стоит в одном месте: наверху CHANGELOG.md, CHANGELOG.ru.md повторяет его.
//   node .github/scripts/version.mjs           напечатать номер
//   node .github/scripts/version.mjs v1.4.2    ещё и сверить метку и убедиться, что npm run release уже прошёл
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NEWS_FILES, parseNews, sameNews } from '../../shared/src/upgrade/system.ts';

const root = resolve(import.meta.dirname, '../..');
const stop = (text) => {
  console.error(text);
  process.exit(1);
};
const [en, ru] = [NEWS_FILES.en, NEWS_FILES.ru].map((file) => {
  const { news, wrong } = parseNews(readFileSync(resolve(root, file), 'utf8'));
  if (wrong.length || !news.length) stop(`${file}: ${wrong.join('; ') || 'в нём нет ни одной версии'}`);
  return news;
});
const odd = sameNews(en, ru);
if (odd.length) stop(`${NEWS_FILES.en} и ${NEWS_FILES.ru} расходятся: ${odd.join('; ')}`);
const [{ version }] = en;
const tag = process.argv[2];
if (tag) {
  if (tag !== `v${version}`) stop(`Метка ${tag}, а наверху ${NEWS_FILES.en} версия ${version}`);
  const story = resolve(root, 'server/test/fixtures', version, 'story.json');
  if (!existsSync(story) || JSON.parse(readFileSync(story, 'utf8')).draft) stop(`Окончательного снимка версии ${version} нет. Сначала npm run release -- ${version}, потом запишите снимок в историю и поставьте метку на неё`);
}
console.log(version);
