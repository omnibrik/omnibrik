// Название и вид, рабочее время.
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { COLORS } from '@crm/shared/directory';
import { isLang, type Lang, LANGS, later, live, mark, tr } from '@crm/shared/i18n';
import { SKIN_IDS, SKINS, USUAL_LOOK } from '@crm/shared/skins';
import { zoneName } from '@crm/shared/zone';
import { bad } from '../../../core/errors.ts';
import { refreshLang } from '../../../core/lang.ts';
import { loadStored, lookOf, wasLogo } from '../../brand.ts';
import { loadWorkdays } from '../../engine/time.ts';
import { describeProps } from '../describe.ts';
import { registerConfigPart } from '../registry.ts';

const LOGO = mark('Id файла в этой системе. Новую картинку ставит операция brand.logo или человек в настройках. null: логотипа нет');
const plain = z.object({
  name: z.string().trim().min(1).max(40).describe('Название системы. Видно на экране входа, в меню и во вкладке браузера'),
  lang: z.enum(Object.keys(LANGS) as [Lang, ...Lang[]]).default('ru').describe('Язык компании. На нём видят систему те, кто не выбрал свой'),
  color: z.enum(COLORS).nullable().default(null).describe('Цвет выделения. null: свой цвет темы, в «Классике» синий'),
  skin: z.enum(SKIN_IDS).default(USUAL_LOOK.skin).describe(later(() => tr('Тема компании. В ней видят систему все, кто не выбрал себе другую. Меняет только вид: цвета, скругления и тени. {list}', { list: SKIN_IDS.map((id) => `${id}: ${tr(SKINS[id].name)} (${tr(SKINS[id].about)})`).join('; ') }))),
  skins: z.array(z.enum(SKIN_IDS)).max(100).overwrite((list) => SKIN_IDS.filter((x) => list.includes(x))).default([...USUAL_LOOK.skins]).describe('Темы на выбор. Какие темы сотрудник может поставить себе. Тема компании разрешена всегда, даже если её здесь нет. Пустой список: у всех тема компании'),
});
/** В сравнении стоят названия тем. В записи истории, сделанной прежней версией, тем ещё нет. */
const skinName = (id: keyof typeof SKINS) => tr(SKINS[id].name);
const named = (x: Partial<z.infer<typeof plain>>) => ({ ...x, ...(x.skin && { skin: skinName(x.skin) }), ...(x.skins && { skins: x.skins.map(skinName) }) });
const brand = plain.extend({ logo: z.guid().nullable().default(null).describe(later(() => tr('Логотип. {about}', { about: tr(LOGO) }))), logoDark: z.guid().nullable().default(null).describe(later(() => tr('Логотип для тёмной темы. {about}', { about: tr(LOGO) }))),
  icon: z.guid().nullable().default(null).describe('Картинка для значка CRM на экране телефона, квадратная, PNG. Id файла в этой системе. null: значок получается из логотипа') });
const LOGOS = live({ logo: 'Логотип', logoDark: 'Логотип для тёмной темы', icon: 'Значок на экране телефона' } as const);
registerConfigPart<z.infer<typeof brand>>({
  tables: ['settings'], key: 'brand', title: mark('Название и вид'), single: true, cap: 'settings', watch: ['/brand'],
  about: mark('Название, язык, цвет, логотип и тема оформления системы. Логотип это файл, поэтому в файл настройки и в шаблон он не попадает.'),
  local: ['logo', 'logoDark', 'icon'],
  schema: brand,
  read: async ({ db }) => {
    const stored = await loadStored(db);
    const { name, color, lang, logoId, logoDarkId, iconId } = stored;
    return { name, lang: isLang(lang) ? lang : 'ru', color: color as z.infer<typeof brand>['color'], ...lookOf(stored), logo: logoId, logoDark: logoDarkId, icon: iconId };
  },
  diff({ before, after, name }) {
    const lines = describeProps(plain.shape, named(before), named(after), name);
    for (const [k, title] of Object.entries(LOGOS) as [keyof typeof LOGOS, string][]) if (before[k] !== after[k]) lines.push(`${title}: ${!after[k] ? tr('убран') : before[k] ? tr('заменён') : tr('поставлен')}`);
    return lines.length ? [{ part: 'brand', path: 'brand', kind: 'change', title: tr('Название и вид'), lines }] : [];
  },
  async apply(ctx) {
    const { lang } = ctx.after;
    if (!LANGS[lang].ready) throw bad(tr('Перевод на язык «{name}» ещё не закончен, выбрать его пока нельзя', { name: LANGS[lang].name }));
    // Язык компании сервер держит в памяти. После отмены его нужно вернуть.
    ctx.onEnd(refreshLang);
    const { logo, logoDark, icon, skin, skins, ...rest } = ctx.after;
    const next = { logo, logoDark, icon };
    for (const k of ['logo', 'logoDark', 'icon'] as const) {
      const id = next[k];
      if (!id || [ctx.before.logo, ctx.before.logoDark, ctx.before.icon].includes(id) || (await wasLogo(ctx.tx, id))) continue;
      next[k] = ctx.before[k];
      ctx.warn('note', tr('{LOGOS}: этой картинки здесь нет, загрузите её в настройках', { LOGOS: LOGOS[k] }), 'brand');
    }
    // Темы называем, только если их меняют: иначе правка названия стёрла бы сохранённую тему, которой эта версия не знает.
    await ctx.call('PUT', '/brand', { ...rest, ...(skin !== ctx.before.skin && { skin }), ...(!same(skins, ctx.before.skins) && { skins }), logoId: next.logo, logoDarkId: next.logoDark, iconId: next.icon });
  },
});

/** Прежнее название пояса и нынешнее это одно и то же: иначе файл настройки вечно показывал бы разницу. Неизвестный пояс отклонит сохранение. */
const knownZone = (tz: string): string => {
  try {
    return zoneName(tz);
  } catch {
    return tz;
  }
};
const workdays = z.object({
  days: z.array(z.number().int().min(1).max(7)).min(1).describe('Рабочие дни. Номера дней недели, 1 это понедельник'),
  from: z.string().describe('Начало дня. ЧЧ:ММ'),
  to: z.string().describe('Конец дня. ЧЧ:ММ'),
  holidays: z.array(z.string()).default([]).describe('Праздники. Даты ГГГГ-ММ-ДД, в которые не работают'),
  timezone: z.string().overwrite(knownZone).describe('Часовой пояс. Например Europe/London'),
});
registerConfigPart<z.infer<typeof workdays>>({
  tables: ['settings'], key: 'workdays', title: mark('Рабочее время'), single: true, cap: 'settings', watch: ['/settings'],
  about: mark('По рабочему времени считаются сроки шагов в рабочих днях.'),
  schema: workdays,
  read: async ({ db }) => {
    const { days, from, to, holidays, timezone } = await loadWorkdays(db);
    return { days: [...days], from, to, holidays: [...holidays], timezone };
  },
  diff({ before, after, name }) {
    const lines = describeProps(workdays.shape, before, after, name);
    return lines.length ? [{ part: 'workdays', path: 'workdays', kind: 'change', title: tr('Рабочее время'), lines }] : [];
  },
  apply: (ctx) => ctx.call('PUT', '/settings', { workdays: ctx.after }),
});
