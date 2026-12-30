// «Где застряло и почему». Сама операция requests.stuck живёт в модуле «Присмотр»: человек на экране и агент видят одно и то же.
import { z } from 'zod';
import { mark } from '@crm/shared/i18n';
import { allows, getOperation, runOperation } from '../../../core/operations.ts';
import { data, readForeign, seesData, tool, type Tool } from '../common.ts';

export const stuckTools: Tool[] = [
  tool({
    name: 'what_is_stuck', title: mark('Где застряло и почему'), hints: { reads: true, again: true }, when: (a) => seesData(a) && allows(a.rights, getOperation('requests.stuck')!),
    about: mark('Заявки, которые не двигаются: остановлены ошибкой, просрочены, исполнитель сообщил, что не получается, много раз возвращались на доработку или стоят дольше обычного. Возвращает причину словами, шаг, кто держит, id задачи и у кого сколько таких. Отдельно в steps: шаги, на которых за неделю необычно много возвратов, ошибок или просрочек, тогда дело в самом процессе. Отвечает на вопросы «почему застряли сделки» и «кто на чём остановился». Дальше: поторопить tasks.remind, передать другому tasks.pass, повторить упавший шаг requests.retry, подробности одной заявки requests.get.'),
    input: z.strictObject({ process: z.string().min(1).max(200).optional().describe('Процесс: название или id. Без него: все, за которыми следит человек'), limit: z.number().int().min(1).max(50).default(20).describe('Сколько заявок показать') }),
    async run(q, a) {
      const r = await runOperation(a.app, a.caller, 'requests.stuck', q);
      if (r.foreign) await readForeign(a);
      return data(r.output);
    },
  }),
];
