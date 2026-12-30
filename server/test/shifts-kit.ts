// Общее для тестов графика: смена относительно «сейчас» и короткие запросы от имени человека.
import { addDays } from '@crm/shared/report';
import type { MyShifts, ShiftBoard, ShiftBody, ShiftEdited } from '@crm/shared/shifts';
import { ok } from './motivation-kit.ts';
import type { Client, TestApp } from './helpers.ts';

export { ok };
export const TZ = 'Asia/Karachi';
export const dateIn = (tz: string, at = new Date()) => at.toLocaleDateString('en-CA', { timeZone: tz });
export const today = () => dateIn(TZ);
/** Понедельник недели, которая начнётся через n недель. */
export function monday(n = 1): string {
  const d = today();
  return addDays(d, 1 - (new Date(`${d}T00:00:00Z`).getUTCDay() || 7) + 7 * n);
}
/** Смена, которая началась a часов назад и кончится через b часов. */
export function near(a: number, b: number): Pick<ShiftBody, 'day' | 'from' | 'to'> {
  const [x, y] = [new Date(Date.now() + a * 3_600_000), new Date(Date.now() + b * 3_600_000)];
  const clock = (d: Date) => d.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  return { day: dateIn(TZ, x), from: clock(x), to: clock(y) };
}
export const body = (userId: string | null, day: string, from: string, to: string, more: Partial<ShiftBody> = {}): ShiftBody => ({ userId, teamId: null, roleId: null, kindId: null, day, from, to, rest: 0, note: '', ...more });
export const board = async (u: Client, from: string, to = from, team = '') => ok(await u.get<ShiftBoard>(`/shifts?from=${from}&to=${to}${team && `&team=${team}`}`));
export const own = async (u: Client, from: string, to = from) => ok(await u.get<MyShifts>(`/shifts/mine?from=${from}&to=${to}`));
export const edit = async (u: Client, b: object) => ok(await u.post<ShiftEdited>('/shifts/edit', b));
/** Поставить и сразу опубликовать. Возвращает id по порядку. */
export async function put(u: Client, ...add: ShiftBody[]): Promise<string[]> {
  const { added } = await edit(u, { add });
  const days = add.map((s) => s.day).sort();
  ok(await u.post('/shifts/publish', { from: days[0], to: days.at(-1) }));
  return added;
}
export async function rules(t: TestApp, more: object = {}): Promise<void> {
  await t.sql`delete from settings where key = 'shifts'`;
  ok(await t.admin.put('/settings/shifts', { ...ok(await t.admin.get<object>('/settings/shifts')), ...more }));
}
export const wipe = (t: TestApp) => t.sql`truncate shifts, shift_drafts, shift_edits, shift_asks, shift_wishes, shift_cuts, notifications cascade`;
export const told = async (t: TestApp, u: Client) => (await t.sql<{ text: string }[]>`select text from notifications where user_id = ${u.id} order by id`).map((n) => n.text);
export const workdays = (t: TestApp, timezone = TZ) => t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone })}) on conflict (key) do update set value = excluded.value`;
export const code = (r: { status: number; body: any }) => [r.status, r.body?.error?.message] as const;
