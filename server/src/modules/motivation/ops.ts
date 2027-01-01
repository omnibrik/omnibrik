// Что из мотивации открыто ключам API и ИИ-агенту: проверить правило на прошлом месяце. Кто сколько получил, это личные данные, их здесь нет.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { toMajor } from '@crm/shared/money';
import type { CheckReply, RuleRow } from '@crm/shared/motivation';
import { registerOperation, registerScope } from '../../core/operations.ts';
import { choose } from '../api/names.ts';

registerScope({ id: 'motivation', name: mark('Мотивация'), about: mark('Правила комиссий и проверка, сколько по ним вышло бы. Имён сотрудников и их сумм здесь нет'), levels: ['none', 'read'], caps: { read: ['motivation'] } });

const sums = z.array(z.object({ currency: z.string().describe('Валюта'), amount: z.number().describe('Сумма в основных единицах') }));
registerOperation({
  id: 'motivation.rules', title: mark('Правила комиссий'), about: mark('За что, кому и сколько начисляется, словами. Собрать и поменять правила можно документом настройки, раздел commissionRules.'), scope: 'motivation', kind: 'read', input: z.object({}), example: {},
  output: z.object({ items: z.array(z.object({ id: z.string().describe('id'), name: z.string().describe('Название'), active: z.boolean().describe('Включено'), text: z.string().describe('Правило словами'), broken: z.string().nullable().describe('Что в нём сломалось. null: всё в порядке'), warn: z.string().nullable().describe('Где правило заплатит дважды за одно и то же или после отказа. null: таких мест нет') })).describe('Правила') }),
  run: async (_q, ctx) => ({ items: (await ctx.call<RuleRow[]>('GET', '/motivation/rules')).filter((r) => !r.archived).map(({ id, name, active, text, broken, warn }) => ({ id, name, active, text, broken, warn })) }),
});
registerOperation({
  id: 'motivation.check', title: mark('Проверить правило комиссий'), about: mark('Сколько начислилось бы по правилу за месяц. Ничего не начисляет. Подходит и для выключенного правила: проверьте его до того, как человек включит.'), scope: 'motivation', kind: 'read',
  input: z.object({ rule: z.string().min(1).max(200).describe('Правило: название или id'), month: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/).optional().describe('Месяц ГГГГ-ММ. По умолчанию прошлый') }), example: { rule: 'Комиссия за сделки' },
  output: z.object({
    month: z.string().describe('Месяц'), requests: z.number().describe('Закрытых заявок просмотрено'), matched: z.number().describe('Из них подошло правилу'), people: z.number().describe('Сколько человек получили бы комиссию'),
    totals: sums.describe('Всего по валютам'), problems: z.array(z.object({ text: z.string().describe('Что помешало посчитать'), count: z.number().describe('Сколько раз') })).describe('Чего не удалось посчитать'),
  }),
  run: async (q, ctx) => {
    const rules = (await ctx.call<RuleRow[]>('GET', '/motivation/rules')).filter((r) => !r.archived);
    const rule = choose(rules, q.rule, tr('Правила «{name}» нет', { name: q.rule }));
    const r = await ctx.call<CheckReply>('POST', '/motivation/check', { def: rule.def, month: q.month });
    return { month: r.month, requests: r.requests, matched: r.matched, people: r.people.length, totals: r.totals.map((t) => ({ currency: t.currency, amount: toMajor(t.amount, t.currency) })), problems: r.problems };
  },
});
