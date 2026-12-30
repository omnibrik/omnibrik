// Модули в разделах системы: блок страницы и правила для модулей в едином документе. Сами модули в документ не входят: их ставят файлом, с согласием на права.
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { mark, tr } from '@crm/shared/i18n';
import { LIMIT_KEYS, PLUGIN_LIMITS, SEES_COVERED, SEES_PERSONAL, UPDATES, type PluginRules } from '@crm/shared/plugin';
import type { ModuleBlock } from '@crm/shared/section';
import { bad } from '../../core/errors.ts';
import { registerConfigPart } from '../config/registry.ts';
import { registerBlock } from '../views/blocks.ts';
import { loadRules, rulesSchema } from './rules.ts';
import { loosened } from './setup.ts';
import { sectionPanel } from './spots.ts';
import { refreshPlugins } from './store.ts';

registerBlock<ModuleBlock>({
  kind: 'module', about: mark('Страница установленного модуля'), schema: { module: z.string().max(60).default('').describe('Имя модуля, например example.stock'), panel: z.string().max(40).default('').describe('Какая из его страниц для раздела') },
  // Модуль выключили или удалили: блока на странице нет, а в настройке раздела он остаётся.
  async sight(_db, _user, b) {
    const view = sectionPanel(b.module, b.panel);
    return view && { ...b, view };
  },
});

/** Поле в документе: bases.klienty.fields.phone. */
const FIELD = /^bases\.([a-z][a-z0-9_]*)\.fields\.([a-z][a-z0-9_]*)$/;
registerConfigPart<PluginRules>({
  tables: ['settings'], key: 'modules', title: mark('Модули'), single: true, cap: ['settings', 'modules'], needs: ['bases'], watch: ['/modules/rules'], local: ['own'], whole: ['known', 'own'],
  about: mark('Правила для модулей: доверенные авторы, когда обновлять, что им видно из личного и скрытого, пределы и каталог. Сами модули сюда не входят: каждый ставят отдельно и соглашаются с его правами. В own имя модуля (example.stock) и то, чем он отличается от общего правила; hide это адреса полей: bases.klienty.fields.phone.'),
  schema: rulesSchema as unknown as z.ZodType<PluginRules>,
  async read({ db, names, ref }) {
    const rules = await loadRules(db);
    const ids = [...new Set(Object.values(rules.own).flatMap((x) => x.hide))];
    const at = new Map((ids.length ? await db<{ id: string; base_id: string }[]>`select id, base_id from fields where id = any(${ids})` : []).map((f) => [f.id, `${ref('bases', f.base_id)}.fields.${names.key(`bases/${f.base_id}/fields`, f.id)}`]));
    return { ...rules, own: Object.fromEntries(Object.entries(rules.own).map(([code, x]) => [code, { ...x, hide: x.hide.flatMap((id) => at.get(id) ?? []).filter((a) => FIELD.test(a)).sort() }])) };
  },
  diff({ before, after }) {
    const lines = [...changes(before, after)];
    return lines.length ? [{ part: 'modules', path: 'modules', kind: 'change', title: tr('Модули'), lines }] : [];
  },
  human: (before: PluginRules, after: PluginRules) => {
    const open = loosened(before, after);
    if (after.catalog && after.catalog !== before.catalog) open.push(tr('Каталог модулей будет браться с нового адреса: {url}', { url: after.catalog }));
    return open.length ? open.join('. ') : null;
  },
  async apply(ctx) {
    if (same(ctx.before, ctx.after)) return;
    for (const text of loosened(ctx.before, ctx.after)) ctx.warn('rights', text, 'modules');
    const own = Object.fromEntries(Object.entries(ctx.after.own).map(([code, x]) => [code, {
      ...x, hide: x.hide.map((address) => {
        const [, base, key] = FIELD.exec(address) ?? [];
        const f = base && ctx.names.byKey(`bases/${ctx.id(`bases.${base}`)}/fields`, key);
        if (!f) throw bad(tr('Поля {address} нет. Адрес поля выглядит так: bases.klienty.fields.phone', { address }));
        return f.id;
      }),
    }]));
    // Правила лежат в памяти сервера: если применение отменят, их нужно перечитать.
    ctx.onEnd(refreshPlugins);
    await ctx.call('PUT', '/modules/rules', { ...ctx.after, own });
  },
});

function* changes(a: PluginRules, b: PluginRules): Generator<string> {
  const move = (name: string, was: string, now: string) => (was === now ? [] : [tr('{name}: {was} → {now}', { name, was, now })]);
  const limit = (name: string, was: number | undefined, now: number | undefined) => move(name, was === undefined ? tr('как у всех') : String(was), now === undefined ? tr('как у всех') : String(now));
  yield* move(tr('Адрес каталога'), a.catalog ?? tr('нет'), b.catalog ?? tr('нет'));

  yield* move(tr('Доверенные авторы'), a.known.map((x) => x.name).join(', ') || tr('нет'), b.known.map((x) => x.name).join(', ') || tr('нет'));
  yield* move(tr('Обновления'), tr(UPDATES[a.updates]), tr(UPDATES[b.updates]));
  yield* move(tr('Личные поля'), tr(SEES_PERSONAL[a.personal]), tr(SEES_PERSONAL[b.personal]));
  yield* move(tr('Секреты и скрытая часть значений'), tr(SEES_COVERED[a.covered]), tr(SEES_COVERED[b.covered]));
  for (const k of LIMIT_KEYS) yield* limit(tr(PLUGIN_LIMITS[k].name), a.limits[k], b.limits[k]);

  for (const code of new Set([...Object.keys(a.own), ...Object.keys(b.own)])) if (!same(a.own[code] ?? null, b.own[code] ?? null)) yield tr('Свои правила модуля {code} изменятся', { code });
}
