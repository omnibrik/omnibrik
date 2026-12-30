// Состояние сервера и сроки хранения. Файлы миграций: 95x.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PROBLEMS, type Crash } from '@crm/shared/health';
import { mark, tr } from '@crm/shared/i18n';
import { config } from '../../config.ts';
import { need } from '../../core/access.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { audit } from '../../core/events.ts';
import { registerOperation } from '../../core/operations.ts';
import type { Sql } from '../../db.ts';
import { time } from '../api/names.ts';
import './config-part.ts';
import { rulesRoutes } from './rules.ts';
import { serverState, tellProblems } from './state.ts';
import { sweepOld } from './sweep.ts';

coverRoutes([{ part: 'server' }, 'PUT /settings/server'], [{ op: 'server.forget' }, 'DELETE /health/crashes']);

const MINUTE = 60_000;
let look = 0;
let sweep = 0;
/** Включает её только работающий сервер, serve.ts: в тестах и пробной копии место на диске и прошлогодние записи никого не касаются. */
export async function upkeepTick(sql: Sql): Promise<void> {
  const now = Date.now();
  if (look <= now) {
    look = now + 5 * MINUTE;
    // Процесс, который пропал без прощания, сам свою отметку не уберёт.
    await sql`delete from server_processes where seen_at < now() - interval '5 minutes'`;
    if (!config.sandbox) await tellProblems(sql, (await serverState(sql)).found);
  }
  if (sweep <= now) {
    sweep = now + 30 * MINUTE;
    if (await sweepOld(sql)) sweep = Date.now() + MINUTE;
  }
}

const count = z.number();
registerOperation({
  id: 'server.state', title: mark('Состояние сервера'), about: mark('Работает ли сервер как надо: процессы, очередь событий, место на диске, размер базы, последняя резервная копия. problems: что требует внимания, пусто значит всё в порядке.'), scope: 'system', kind: 'read',
  words: mark('сервер состояние место на диске память очередь резервная копия бэкап здоровье медленно тормозит не работает server health disk space queue backup status'), input: z.object({}), example: {},
  output: z.object({
    problems: z.array(z.object({ kind: z.enum(PROBLEMS).describe('disk место, backup копия, queue очередь отстаёт, failed события с ошибкой, crash сломалась сама программа, zone база не знает часовой пояс компании'), text: z.string().describe('Что не так и что делать') })).describe('Что требует внимания'),
    processes: z.array(z.object({ duty: z.boolean().describe('Ведёт очередь, таймеры и расписания'), memory: count.describe('Занято памяти, МБ'), startedAt: time.describe('Когда запущен') })).describe('Процессы сервера'),
    queue: z.object({ waiting: count.describe('Событий ждёт'), late: count.describe('Отставание, минут'), failed: count.describe('Не обработано за сутки') }).describe('Очередь событий'),
    disk: z.object({ free: count.describe('Свободно, байт'), total: count.describe('Всего, байт') }).nullable().describe('Диск с файлами'),
    database: z.object({ bytes: count.describe('Размер базы, байт'), connections: count.describe('Открыто соединений'), most: count.describe('Соединений можно открыть') }).describe('База данных'),
    backup: z.object({ at: time.describe('Когда'), ok: z.boolean().describe('Удалась ли'), bytes: count.nullable().describe('Размер, байт') }).nullable().describe('Последняя резервная копия. null: копий ещё не было'),
    crashes: z.array(z.object({
      place: z.string().describe('Что делала программа: адрес запроса или фоновая работа'), reason: z.string().describe('Причина словами программы, без чужих данных'), source: z.string().describe('Файл и строка программы. Пусто: неизвестно'),
      version: z.string().describe('Версия CRM'), times: count.describe('Сколько раз'), person: z.string().nullable().describe('У кого в последний раз. null: в фоновой работе'), since: time.describe('Впервые'), at: time.describe('В последний раз'),
    })).describe('Поломки самой программы за две недели, свежие сверху. Передайте их разработчику дословно'),
  }),
  run: async (_q, ctx) => {
    const s = await ctx.call('GET', '/health/state');
    return { problems: s.problems, processes: s.processes.map((p: { duty: boolean; memory: number; startedAt: string }) => ({ duty: p.duty, memory: p.memory, startedAt: p.startedAt })), queue: s.queue, disk: s.disk, database: s.database, backup: s.backup && { at: s.backup.at, ok: s.backup.ok, bytes: s.backup.bytes }, crashes: s.crashes.map(({ id: _, ...c }: Crash) => c) };
  },
});
registerOperation({
  id: 'server.forget', title: mark('Очистить список поломок'), about: mark('Стирает записи о поломках программы. Делайте это, когда причина исправлена: если поломка повторится, она запишется снова.'), scope: 'system', kind: 'write',
  words: mark('очистить убрать поломки ошибки сервера список clear crashes errors'), input: z.object({}), example: {}, output: z.object({ count: count.describe('Сколько записей стёрто') }), trace: () => ({}), back: () => tr('Вернуть список нельзя, на работу CRM он не влияет'),
  run: async (_q, ctx) => ctx.whole('DELETE', '/health/crashes'),
});

export default async function health(app: FastifyInstance) {
  const { sql } = app;
  /** Спрашивать могут часто и кто угодно, а база отвечает не чаще раза в секунду. */
  let last = { at: 0, ok: Promise.resolve(false) };
  const works = () => new Promise<boolean>((done) => {
    const slow = setTimeout(() => done(false), 3000);
    sql`select 1`.then(() => done(true), () => done(false)).finally(() => clearTimeout(slow));
  });
  app.get('/health', { config: { public: true } }, async (_req, reply) => {
    if (last.at < Date.now() - 1000) last = { at: Date.now(), ok: works() };
    const ok = await last.ok;
    return reply.status(ok ? 200 : 503).header('cache-control', 'no-store').send({ ok });
  });
  app.get('/health/state', async (req) => {
    need(req, 'settings');
    const { found: _, ...state } = await serverState(sql);
    return state;
  });
  app.delete('/health/crashes', async (req) => {
    const u = need(req, 'settings');
    return sql.begin(async (tx) => {
      const { count: n } = await tx`delete from crashes`;
      if (n) await audit(tx, { userId: u.id, action: 'delete', entity: 'settings', title: tr('Поломки программы'), data: { count: n } });
      return { count: n };
    });
  });
  rulesRoutes(app);
}
