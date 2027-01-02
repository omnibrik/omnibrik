// Справка: страницы из docs открываются в системе, поиск находит их обычными словами, а «?» на экранах ведёт на существующую страницу.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { around, search, slug, target, topicsOf, type Help } from '../../web/src/pages/help/pages.ts';
import { topicOf } from '../../web/src/pages/help/topics.ts';
// @ts-expect-error: скрипт проверки словаря написан без типов
import { collect } from '../scripts/lang/collect.mjs';

const root = resolve(import.meta.dirname, '../..');
const read = (lang: string): Help => {
  const dir = resolve(root, 'docs', lang);
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.md'));
  return topicsOf(new Map(files.map((f) => [f.replaceAll('\\', '/').replace(/\.md$/, ''), readFileSync(resolve(dir, f), 'utf8')])));
};
const [ru, en] = [read('ru'), read('en')];
const first = (help: Help, q: string) => search(help, q)[0]?.topic.id;

test('документация цела: пары страниц, ссылки и подписи с экрана', () => {
  assert.match(execFileSync(process.execPath, [resolve(root, 'docs/check.mjs')], { encoding: 'utf8' }), /в порядке/);
});

test('поиск понимает обычные слова и не ломается на знаках', () => {
  assert.equal(first(ru, 'забыл пароль'), 'staff/start');
  assert.equal(first(ru, 'отпуска'), 'staff/me');
  assert.equal(first(ru, 'выгрузить в Excel'), 'admin/tables');
  assert.equal(first(ru, 'потерял телефон'), 'admin/security');
  assert.equal(first(ru, 'уволить сотрудника'), 'admin/people');
  assert.ok(search(ru, 'первый день недели').slice(0, 3).some((f) => f.topic.id === 'admin/general'));
  assert.equal(first(ru, 'обновить систему'), 'admin/updates');
  assert.equal(first(ru, 'значок на главном экране'), 'staff/start');
  assert.equal(first(en, 'time off'), 'staff/me');
  assert.equal(first(en, 'duplicates'), 'admin/tables');
  for (const q of ['', ' ', '(', '$^', '[a-', 'абракадабра']) assert.deepEqual(search(ru, q), [], q);
});

test('мессенджеры находятся и по-русски, с любым окончанием', () => {
  for (const q of ['инстаграм', 'Инстаграме', 'инста', 'инсту']) assert.deepEqual(search(ru, q).map((f) => f.topic.id), search(ru, 'Instagram').map((f) => f.topic.id), q);
  for (const q of ['ватсап', 'вотсап', 'вацап', 'ватсапп', 'вотсапе']) assert.deepEqual(search(ru, q).map((f) => f.topic.id), search(ru, 'WhatsApp').map((f) => f.topic.id), q);
  for (const [q, page] of [['подключить инстаграм', 'admin/instagram'], ['подключить ватсап', 'admin/whatsapp']]) assert.ok(search(ru, q).slice(0, 3).some((f) => f.topic.id === page), q);
  // Соседние слова остаются собой.
  assert.ok(!search(ru, 'инструкция').some((f) => /^Instagram/.test(f.text)) && search(ru, 'инструкция').length > 0);
  assert.ok(around('Подключите Instagram', 'инстаграм').includes('Instagram'), 'и выделяются');
});

test('«Каналы» в настройках находят и те, кто пишет названия по-русски', () => {
  const line = readFileSync(resolve(root, 'web/src/pages/settings/tabs.ts'), 'utf8').split('\n').find((x) => x.includes("path: '/settings/channels'"))!;
  const words = /words: mark\('([^']+)'\)/.exec(line)![1];
  for (const q of ['телеграм', 'инстаграм', 'инста', 'директ', 'ватсап', 'вотсап', 'вацап', 'мессенджеры', 'whatsapp', 'instagram', 'писать первым']) assert.ok(words.includes(q), q);
});

test('найденный раздел открывается по своему заголовку', () => {
  const found = search(ru, 'настроить копии')[0];
  assert.equal(found.topic.id, 'admin/first-day');
  const heads = [...ru.text(found.topic.id)!.matchAll(/^## (.+)$/gm)].map((m) => slug(m[1]));
  assert.ok(heads.includes(slug(found.at)), found.at);
});

test('найденное слово выделяется целиком', () => {
  assert.deepEqual(around('Отпуска и отпуск', 'отпуск'), ['', 'Отпуска', ' и ', 'отпуск', '']);
});

test('к читающему обращаются без мужского рода: «напишите первыми»', () => {
  const wrong = /(напи(сать|шите)|писать|пишете)( \S+)? первым(?!и)|первым написать/i;
  const pages = ru.topics.map((t) => [t.id, `${t.title}\n${ru.text(t.id)}`]);
  const texts = [...(collect().keys as Map<string, { file: string }[]>)].map(([key, at]) => [at[0].file, key]);
  assert.deepEqual([...pages, ...texts].flatMap(([from, text]) => { const m = wrong.exec(text); return m ? [`${from}: ${m[0]}`] : []; }), []);
});

test('ссылки: свои страницы внутри, остальное на странице проекта', () => {
  assert.deepEqual(target('admin/tables', '../recipes/booking.md'), { page: 'recipes/booking', at: '' });
  assert.deepEqual(target('install', 'admin/first-day.md#войти'), { page: 'admin/first-day', at: 'войти' });
  assert.deepEqual(target('develop/start', '../../../CONTRIBUTING.md'), { file: 'CONTRIBUTING.md' });
  assert.equal(target('api', 'https://example.com/a.md'), null);
});

test('«?» на каждом экране ведёт на страницу, которая есть на обоих языках', () => {
  const app = readFileSync(resolve(root, 'web/src/app/App.tsx'), 'utf8');
  const paths = [...app.matchAll(/<Route path="(\/[a-z]*)/g)].map((m) => m[1]);
  const settings = [...readFileSync(resolve(root, 'web/src/pages/settings/tabs.ts'), 'utf8').matchAll(/path: '(\/settings[^']*)'/g)].map((m) => m[1]);
  assert.ok(paths.length > 15 && settings.length > 15);
  // Свои разделы собирает компания, а у самой справки вопроса нет.
  const without = new Set(['/s', '/guard', '/help']);
  for (const path of [...paths, ...settings]) {
    const topic = topicOf(path);
    if (without.has(path)) assert.equal(topic, null, path);
    else assert.ok(topic && existsSync(resolve(root, 'docs/ru', `${topic}.md`)) && existsSync(resolve(root, 'docs/en', `${topic}.md`)), `${path}: ${topic}`);
  }
  assert.equal(topicOf('/portal'), null);
  // У каждой вкладки настроек своя строка: незнакомый адрес не уезжает на общую страницу и роняет проверку выше.
  assert.equal(topicOf('/settings/unknown'), null);
  assert.deepEqual(['/settings', '/settings/system', '/settings/system/wishes', '/settings/chats', '/settings/profile', '/settings/choices'].map(topicOf), ['admin/general', 'admin/updates', 'admin/updates', 'admin/company', 'admin/people', 'admin/rules']);
});
