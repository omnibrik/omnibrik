// Имена значений в коде и примеры, с которых удобно начать. Без браузера, поэтому проверяется тестами сервера.
import { CODE_NAME } from '@crm/shared/calculator';
import type { FieldType, Json } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';

const LATIN: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
/** «Сумма сделки» → summaSdelki. Занятое имя получает номер. */
export function codeName(name: string, taken: string[]): string {
  const words = [...name.toLowerCase()].map((c) => LATIN[c] ?? c).join('').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const joined = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('').slice(0, 40);
  const base = CODE_NAME.test(joined) ? joined : 'value';
  let out = base;
  for (let n = 2; taken.includes(out); n++) out = `${base}${n}`;
  return out;
}

export interface CodeSample {
  id: string;
  name: string;
  about: string;
  /** name: как значение называется в коде, example: чем заполнить пробу. */
  inputs: { name: string; example: Json }[];
  outputs: { key: string; name: string; type: FieldType }[];
  code: string;
}
export const CODE_SAMPLES: CodeSample[] = [
  {
    id: 'rating', name: mark('Считает рейтинг клиента'), about: mark('Баллы за заказы и сумму, минус за просрочки'),
    inputs: [{ name: 'orders', example: 12 }, { name: 'paid', example: 45000 }, { name: 'late', example: 1 }],
    outputs: [{ key: 'score', name: mark('Рейтинг'), type: 'number' }, { key: 'level', name: mark('Уровень клиента'), type: 'text' }],
    code: tr('// Заказы, оплаченная сумма и число просрочек\nconst points = input.orders * 5 + input.paid / 1000 - input.late * 20;\nconst score = Math.max(0, Math.min(100, Math.round(points)));\n\nreturn {\n  score,\n  level: score >= 70 ? \'Высокий\' : score >= 40 ? \'Средний\' : \'Низкий\',\n};'),
  },
  {
    id: 'mask', name: mark('Прячет номер карты'), about: mark('Оставляет последние четыре цифры'),
    inputs: [{ name: 'card', example: '4400 1234 5678 9010' }],
    outputs: [{ key: 'masked', name: mark('Карта'), type: 'text' }],
    code: tr('const digits = String(input.card ?? \'\').replace(/\\D/g, \'\');\nif (digits.length < 12) throw new Error(\'В номере карты мало цифр\');\n\nreturn { masked: \'•••• \' + digits.slice(-4) };'),
  },
  {
    id: 'workdays', name: mark('Считает дату через рабочие дни'), about: mark('Пропускает субботы и воскресенья'),
    inputs: [{ name: 'from', example: '2026-12-29' }, { name: 'days', example: 5 }],
    outputs: [{ key: 'date', name: mark('Крайний срок'), type: 'date' }],
    code: `const date = new Date(input.from + 'T00:00:00Z');
let left = Number(input.days);

while (left > 0) {
  date.setUTCDate(date.getUTCDate() + 1);
  const day = date.getUTCDay();
  if (day !== 0 && day !== 6) left--;
}

return { date: date.toISOString().slice(0, 10) };`,
  },
  {
    id: 'parse', name: mark('Разбирает текст сообщения'), about: mark('Находит номер заказа и сумму'),
    inputs: [{ name: 'text', example: tr('Заказ № 1207, оплатил 15 400 через банк') }],
    outputs: [{ key: 'order', name: mark('Номер заказа'), type: 'text' }, { key: 'sum', name: mark('Сумма из текста'), type: 'number' }],
    code: tr('const text = String(input.text ?? \'\');\nconst order = text.match(/№\\s*(\\d+)/);\nconst sum = text.match(/оплатил\\s*([\\d\\s]+)/i);\n\n// Вывод виден в пробе и в истории заявки\nconsole.log(\'Нашли заказ:\', order ? order[1] : \'нет\');\n\nreturn {\n  order: order ? order[1] : null,\n  sum: sum ? Number(sum[1].replace(/\\s/g, \'\')) : null,\n};'),
  },
];
/** Чем заполнить пробу, пока значение из заявки не выбрано. */
export const exampleOf = (name: string): Json | undefined => CODE_SAMPLES.flatMap((s) => s.inputs).find((x) => x.name === name)?.example;
