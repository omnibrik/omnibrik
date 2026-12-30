// Шаг «только кто сейчас на смене», когда на смене никого нет.
import { tr } from '@crm/shared/i18n';
import type { Crew } from '../engine/people.ts';
import type { Run, Token } from '../engine/run.ts';
import { momentText } from '../engine/time.ts';
import { nextShift, shiftKey } from './duty.ts';

type Waiting = Pick<Extract<Crew, { kind: 'people' }>, 'roleId' | 'teamId'>;

/** Записывает, до какого времени ждать. Если смен у этой роли в графике нет, ждать можно вечно: об этом узнаёт руководитель. */
export async function tellAlone(run: Run, stepId: string, title: string, crew: Waiting): Promise<void> {
  const people = await run.people();
  const next = await nextShift(run.db, people.holders(crew.roleId!, crew.teamId).filter((p) => !p.away).map((p) => p.id));
  if (next) return run.log('wait', tr('«{title}»: сейчас на смене никого нет. Ближайшая смена {time}, {name}', { title, time: momentText(next.at, run.workdays.timezone), name: people.name(next.userId) ?? '' }), { stepId });
  await run.log('wait', tr('«{title}»: сейчас на смене никого нет, и в графике у этой роли смен нет', { title }), { stepId });
  await run.tell([people.chief(run.teamId)], tr('{request} ждёт смены: «{title}». В графике у этой роли смен нет. Поставьте смену или передайте задачу сами', { request: run.name, title }), undefined, 'stuck');
}

/** Шаг, у которого своей задачи нет, начнётся, когда кто-то выйдет на смену. Будит его shiftTick, таймер здесь только на случай, если роль за это время опустела. */
export async function waitShift(run: Run, token: Token, stepId: string, title: string, crew: Waiting): Promise<void> {
  token.wait = 'shift';
  if (!token.alone) {
    token.alone = true;
    await tellAlone(run, stepId, title, crew);
  }
  await run.timer(token, 'shift', new Date(Date.now() + 10 * 60_000), { key: shiftKey(crew.roleId, crew.teamId) });
}
