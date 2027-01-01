// Руководство автора модуля. Его читает ИИ-агент (get_guide с topic modules), а перечни берутся из кода, поэтому не отстают от системы.
import { z } from 'zod';
import { isObj, type Obj } from '@crm/shared/config/doc';
import { tr, under } from '@crm/shared/i18n';
import { HOOK_EVENT_IDS } from '@crm/shared/operations';
import { LIMIT_KEYS, PLUGIN_FORMAT, PLUGIN_LIMITS } from '@crm/shared/plugin';
import { listOperations, scopesOf } from '../../core/operations.ts';
import { outline } from '../agent/outline.ts';
import { closed } from './host.ts';
import { OWN_PARTS, PARTS } from './parts.ts';
import { CRM_VERSION, fileSchema, ICON_NAMES, modulesScopes } from './schema.ts';

/** Пример на языке того, кто читает. */
const js = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
const exampleModule = () => ({
  format: PLUGIN_FORMAT, id: 'example.notes', name: tr('Заметки'), about: tr('База заметок, счётчик на странице раздела и кнопка в карточке'), version: '1.0.0', author: { name: tr('Автор') }, crm: CRM_VERSION, icon: 'file-text',
  rights: [{ scope: 'bases', level: 'write', of: 'own', why: tr('Отмечать заметки в своей базе') }],
  config: {
    bases: { notes: { name: tr('Заметки'), icon: 'file-text', title: 'text', fields: { text: { name: tr('Текст'), type: 'text', required: true }, done: { name: tr('Готово'), type: 'bool' } } } },
    sections: { notes: { name: tr('Заметки'), icon: 'file-text', blocks: [{ id: 'main', kind: 'module', width: 'full', title: '', module: 'example.notes', panel: 'summary' }] } },
  },
  buttons: [{ id: 'finish', name: tr('Готово'), icon: 'badge-check', place: 'row', bases: ['bases.notes'], run: { fn: 'finish' } }],
  panels: [{ id: 'summary', name: tr('Сводка заметок'), place: 'section', view: { blocks: 'summary' }, actions: ['add'] }],
  code: `const { notes } = crm.bases;
export async function finish({ id }) {
  await crm.call('rows.update', { base: notes.id, items: [{ row: id, fields: { [notes.fields.done]: true } }] });
  return { message: ${js(tr('Отмечено'))} };
}
export async function summary() {
  const { items } = await crm.call('rows.find', { base: notes.id, keys: 'id', limit: 100 });
  return { blocks: [
    { kind: 'numbers', items: [{ label: ${js(tr('Всего'))}, value: items.length }, { label: ${js(tr('Готово'))}, value: items.filter((x) => x.fields[notes.fields.done]).length }] },
    { kind: 'form', button: ${js(tr('Добавить'))}, run: 'add', fields: [{ id: 'text', name: ${js(tr('Текст'))}, type: 'text', required: true }] },
  ] };
}
export async function add({ data }) {
  await crm.call('rows.create', { base: notes.id, items: [{ fields: { [notes.fields.text]: data.text } }] });
  return { ...(await summary()), message: ${js(tr('Добавлено'))} };
}`,
});
/** Проходит проверку целиком: тест ставит этот файл как есть. */
export const EXAMPLE_MODULE = under('ru', exampleModule);

const lines = (...list: (string | string[])[]): string => list.flat().join('\n');
export function moduleGuide(name?: string): string {
  if (name === 'file') {
    const schema = z.toJSONSchema(fileSchema, { io: 'input', unrepresentable: 'any' }) as Obj;
    return lines(tr('# Файл модуля: все свойства'), outline(schema, isObj(schema.$defs) ? schema.$defs : {}), '', tr('Значки: {list}', { list: ICON_NAMES.join(', ') }), tr('События: {list}', { list: HOOK_EVENT_IDS.join(', ') }));
  }
  if (name === 'calls') {
    const open = listOperations().filter((op) => !closed(op));
    return lines(tr('# Что можно вызвать через crm.call и какое право для этого нужно'), modulesScopes().map((s) => `- ${s.id} (${tr(s.name)}): ${open.filter((op) => scopesOf(op)[0] === s.id).map((op) => `${op.id} ${op.kind}`).join(', ') || tr('нет')}`), '', tr('Поля операции покажет find_operations с её именем. Закрыто всё, что меняет права, вход, обновление CRM и адреса, куда уходят данные.'));
  }
  return lines(
    tr('# Модуль'),
    tr('Модуль это один файл JSON: права, настройки, базы, процессы и код. Он добавляет в CRM шаги процессов, кнопки, страницы, каналы переписки, работу по событиям и по расписанию. Если хватает баз и процессов без своего кода, модуль не нужен: соберите их через apply_config и create_process.'),
    '', tr('# Порядок'),
    tr('1. Напишите файл. Все свойства: get_guide с topic: "modules" и name: "file". Операции и права: name: "calls".'),
    tr('2. read modules.check с file: разберёт файл, загрузит код и покажет права, изменения и ошибки. Исправляйте, пока problems не станет пустым.'),
    tr('3. run modules.install с тем же file и stamp из проверки. Права модулю даёт человек: он увидит их списком и подтвердит.'),
    tr('4. Настройки: write modules.settings, modules.open для базы или процесса. Секрет пусть впишет человек на странице модуля. Затем write modules.test и read modules.log.'),
    tr('5. Новая версия: поднимите version, modules.check, modules.update. Правки людей в базах и процессах модуля сохранятся. Не понравилась: те же modules.check и modules.update с past вместо file вернут прошлую.'),
    '', tr('# Код'),
    tr('code это модуль JavaScript в одной строке JSON. Каждая функция из run, view и actions объявляется так: export async function имя(input) { … }. Он работает в песочнице: нет Node, сети, файлов, import, таймеров и DOM. Есть только объект crm:'),
    [
      'crm.call(operation, input)', 'crm.fetch(url, { method, headers, body, json })', 'crm.settings', tr('crm.bases.<ключ>.id, crm.bases.<ключ>.fields.<ключ>'), tr('crm.processes.<ключ>.id'), 'crm.secrets.use(name), crm.secrets.sign(name, data)', 'crm.store.get/set/remove/list', 'crm.later(fn, input, { after })', 'crm.log(...)', 'crm.user, crm.run, crm.lang, crm.companyLang, crm.sandbox, crm.module, crm.url',
    ].map((x) => `- ${x}`),
    tr('Значение секрета код не видит: crm.secrets.use даёт метку, и сервер подставляет вместо неё значение только в запросе на разрешённый адрес.'),
    tr('Поля своих баз называйте через crm.bases, а не русским названием: человек может переименовать поле. Операциям с строками передавайте keys: "id", тогда и ответ придёт с id полей.'),
    tr('Значение списка ответ отдаёт словом, а слово у каждой компании своё. В условии и при записи называйте вариант его ключом: { field, op: "eq", value: "in" }.'),
    tr('Ошибка для человека: throw new Error("Товара нет"). Событие может прийти дважды, поэтому работа должна переживать повтор. Свои правки модулю событием не приходят.'),
    tr('Обычные пределы одного запуска: {list}. Администратор может их поменять. Долгую работу делите через crm.later.', { list: LIMIT_KEYS.filter((k) => ['cpu', 'wall', 'memory', 'calls', 'fetches'].includes(k)).map((k) => `${tr(PLUGIN_LIMITS[k].name).toLowerCase()} ${PLUGIN_LIMITS[k].start}`).join(', ') }),
    '', tr('# Что приходит и что вернуть'),
    tr('- steps: приходят значения inputs, вернуть объект с outputs.'), tr('- events: { event, id, base, process, changed }. Значений нет, их спрашивают через crm.call.'), tr('- buttons: { kind, id, baseId, values }. Вернуть { message, open, set }. set только для place: "form": значения встанут в поля, а сохранит их человек.'),
    tr('- panels с view.blocks: { kind, id, data }. Вернуть { blocks: [ text | numbers | table | form | buttons ] }. Функции из кнопок и форм страницы перечислите в actions.'), tr('- hooks: { method, query, headers, body, raw }. raw это текст как пришёл: по нему сверяют подпись. Адрес для чужого сервиса покажет modules.get.'), tr('- channels.send: { address, text, files, last }, вернуть { externalId }. channels.act: { act, message, text }. Входящее передаёт операция channels.receive, правку и удаление клиента channels.change, новый адрес channels.address. Канал с обычного аккаунта объявляйте с oneByOne: true.'),
    '', tr('# Права'),
    tr('rights: scope, level (read, write, remove), of и why простыми словами. Просите самое узкое: own только своё, chosen только то, что человек выберет в настройках (kind: base или process), all всё. Личные поля это отдельное право personal. Куда уходят данные, перечислите в hosts.'),
    tr('Разделы: {list}.', { list: modulesScopes().map((s) => s.id).join(', ') }),
    '', tr('# Языки'),
    tr('Модуль для своей компании пишите обычными строками на её языке. Модуль для других пишите сразу на нескольких: любой текст, и в config тоже, бывает { "ru": "Склад", "en": "Warehouse" }. Так пишут названия баз, полей и вариантов, вопросы и сообщения процессов, отчёты и разделы. Компания получит свой язык, а если его нет, английский.'),
    tr('Код узнаёт язык сам: crm.lang это язык того, кто смотрит, на нём отвечают кнопка и страница; crm.companyLang это язык компании, на нём пишут в базы. Сменит компания язык, её таблицы останутся с прежними названиями.'),
    '', tr('# config'),
    tr('Те же разделы, что в apply_config: {list}. Ключи баз и процессов свои: чужой объект с таким же ключом модуль не тронет. Страницу модуля в раздел ставит блок { kind: "module", module, panel }.', { list: Object.keys(PARTS).join(', ') }), tr('Удаляются вместе с модулем: {list}. Базы с данными остаются.', { list: OWN_PARTS.filter((x) => x !== 'bases').join(', ') }),
    '', tr('# Пример, который работает как есть'), JSON.stringify(exampleModule()),
  );
}
