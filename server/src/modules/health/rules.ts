// Сроки хранения и предупреждения: чтение и запись. Сроки берут отсюда и другие модули, поэтому здесь ничего, кроме ядра.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { KEEP_LIMITS, PORTION_LIMITS, rulesOf, SERVER_DEFAULT, WARN_LIMITS, type KeepKey, type ServerRules, type ServerRulesView } from '@crm/shared/health';
import { later, tr } from '@crm/shared/i18n';
import { need } from '../../core/access.ts';
import { bad } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';

export async function loadRules(db: Db): Promise<ServerRules> {
  const [s] = await db<{ value: Partial<ServerRules> }[]>`select value from settings where key = 'server'`;
  return rulesOf(s?.value);
}

const within = (min: number, max: number) => z.number('Напишите число').int('Нужно целое число').min(min, later(() => tr('Не меньше {n}', { n: min }))).max(max, later(() => tr('Не больше {n}', { n: max })));
export const term = (k: KeepKey) => within(KEEP_LIMITS[k].min, KEEP_LIMITS[k].max);
export const limit = (k: keyof typeof WARN_LIMITS) => within(WARN_LIMITS[k][0], WARN_LIMITS[k][1]);
export const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Время вида 02:00');
export const portion = within(...PORTION_LIMITS);
const body = z.object({
  keep: z.object({
    trash: term('trash'), notices: term('notices').nullable(), drafts: term('drafts').nullable(), history: term('history').nullable(), audit: term('audit').nullable(), views: term('views').nullable(),
    hooks: term('hooks'), copies: term('copies'), events: term('events'), failed: term('failed'),
  }),
  warn: z.object({ disk: limit('disk').nullable(), backup: limit('backup').nullable(), late: limit('late').nullable(), failed: limit('failed').nullable(), crash: limit('crash').nullable().default(SERVER_DEFAULT.warn.crash), repeat: limit('repeat'), roles: z.array(z.guid()).max(50) }),
  sweep: z.object({ hours: z.object({ from: clock, to: clock }).nullable().refine((h) => !h || h.from !== h.to, 'Начало и конец совпадают'), portion }),
});

const TABLES: Partial<Record<KeepKey, string[]>> = { notices: ['notifications'], drafts: ['drafts'], history: ['row_history'], audit: ['audit_log'], views: ['view_log'], hooks: ['webhook_deliveries'], copies: ['agent_copies'], events: ['outbox', 'timers'], failed: ['crashes'] };

export function rulesRoutes(app: FastifyInstance): void {
  const { sql } = app;
  const view = async (): Promise<ServerRulesView> => {
    const list = await sql<{ name: string; bytes: number }[]>`select x as name, pg_total_relation_size(x::regclass)::float8 as bytes from unnest(${Object.values(TABLES).flat()}::text[]) x`;
    const size = new Map(list.map((x) => [x.name, x.bytes]));
    return { rules: await loadRules(sql), bytes: Object.fromEntries(Object.entries(TABLES).map(([k, names]) => [k, names.reduce((n, x) => n + (size.get(x) ?? 0), 0)])) };
  };
  app.get('/settings/server', async (req) => {
    need(req, 'settings');
    return view();
  });
  // Более короткий срок стирает старое навсегда, поэтому нужен свежий вход.
  app.put('/settings/server', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'settings');
    const next: ServerRules = read(body, req.body);
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('settings:server', 0))`;
      const roles = [...new Set(next.warn.roles)];
      if (roles.length && (await tx`select 1 from roles where id = any(${roles}::uuid[])`).length !== roles.length) throw bad('Одной из ролей больше нет. Обновите страницу');
      const before = await loadRules(tx);
      await tx`insert into settings (key, value) values ('server', ${tx.json(next as never)}) on conflict (key) do update set value = excluded.value`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Сервер и хранение'), data: { before, after: next } });
    });
    return view();
  });
}
