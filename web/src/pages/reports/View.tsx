// Отчёт: числа за выбранный период, выгрузка, рассылка и доступ.
import { CalendarClock, Copy, Download, MoreHorizontal, Pencil, Trash2, Users } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { can } from '@crm/shared/rights';
import type { ReportCard } from '@crm/shared/report';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useMe } from '../../app/session';
import { Dialog, Empty, Loading, PageHead } from '../../ui/kit';
import { say } from '../../ui/toast';
import { downloadFile } from '../bases/data';
import { AddToMenu } from '../sections/AddToMenu';
import { savedPlace, useReport, type Range } from './data';
import { Drill } from './Drill';
import { PeriodPicker } from './Period';
import { periodText, ReportBody, type Pick } from './Result';
import { RolesAccess } from './RolesAccess';
import { ScheduleDialog } from './Schedule';

export async function download(url: string, body: object): Promise<void> {
  say(tr('Готовим файл…'));
  try {
    await downloadFile(url, body);
    say(tr('Файл готов'));
  } catch (e) {
    say((e as Error).message);
  }
}

export function ReportPage({ id }: { id: string }) {
  const { data, error } = useGet<ReportCard>(`/reports/${id}`);
  if (error) return <Empty title={tr('Отчёт недоступен')} text={error.message}><Link href="/reports" className="btn">{tr('Все отчёты')}</Link></Empty>;
  return data ? <Opened key={data.id} card={data} /> : <Loading />;
}

function Opened({ card }: { card: ReportCard }) {
  const [, go] = useLocation();
  const { access } = useMe();
  const fresh = new URLSearchParams(useSearch()).get('new') !== null;
  const [period, setPeriod] = useState<Range | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [dialog, setDialog] = useState<'access' | 'schedule' | null>(null);
  const place = savedPlace(card.id);
  const range = period ?? undefined;
  const q = useReport(place, range);
  const remove = useSend(() => api.del(`/reports/${card.id}`), {
    refresh: ['/reports'],
    onDone: () => { go('/reports'); say(tr('Отчёт «{name}» удалён', { name: card.name }), () => void api.post(`/reports/${card.id}/restore`).then(() => refresh('/reports'), (e: Error) => say(e.message))); },
  });
  const copy = useSend(() => api.post<{ id: string }>('/reports', { name: tr('{name}, копия', { name: card.name }).slice(0, 120), about: card.about, config: card.config }), { refresh: ['/reports'], onDone: ({ id }) => go(`/reports/${id}/edit`) });
  return (
    <div className="page vw">
      <PageHead title={card.name} about={card.about || undefined}
        actions={(
          <>
            {q.data?.may.export && <button type="button" className="btn" onClick={() => void download(`/data/reports/${card.id}/export`, range ? { period: range } : {})}><Download size={15} /> {tr('В Excel')}</button>}
            {card.edit && !card.archived && (
              <>
                <Link href={`/reports/${card.id}/edit`} className="btn"><Pencil size={14} /> {tr('Настроить')}</Link>
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild><button type="button" className="btn" aria-label={tr('Ещё действия')}><MoreHorizontal size={16} /></button></DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content className="menu" align="end" sideOffset={4}>
                      <DropdownMenu.Item className="menu-item" onSelect={() => setDialog('access')}><Users size={16} /> {tr('Кому открыт')}</DropdownMenu.Item>
                      <DropdownMenu.Item className="menu-item" onSelect={() => setDialog('schedule')}><CalendarClock size={16} /> {tr('Присылать по расписанию')}</DropdownMenu.Item>
                      <DropdownMenu.Item className="menu-item" onSelect={() => copy.mutate()}><Copy size={16} /> {tr('Сделать копию')}</DropdownMenu.Item>
                      <DropdownMenu.Item className="menu-item" onSelect={() => remove.mutate()}><Trash2 size={16} /> {tr('Удалить')}</DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </>
            )}
          </>
        )} />
      {fresh && card.edit && (
        <div className="rp-fresh">
          <p>{tr('Отчёт сохранён. Пока его видят только администратор и те, кто собирает отчёты.')}</p>
          <button type="button" className="btn small" onClick={() => setDialog('access')}>{tr('Открыть ролям')}</button>
          {can(access, 'sections') && <AddToMenu kind="report" id={card.id} />}
        </div>
      )}
      {card.archived && <p className="rp-warn">{tr('Отчёт удалён. Вернуть его можно в списке отчётов.')}</p>}
      <div className="rp-bar-top">
        <PeriodPicker value={period ?? card.period} onChange={setPeriod} />
        {q.data && <span className="hint">{periodText(q.data)}</span>}
      </div>
      <section className="panel rp-paper"><ReportBody q={q} onPick={setPick} /></section>
      {pick && <Drill place={place} pick={pick} period={range} onClose={() => setPick(null)} />}
      <Dialog open={dialog === 'access'} onOpenChange={() => setDialog(null)} title={tr('Кому открыт отчёт')}><RolesAccess object="report" id={card.id} hint={tr('Отчёт показывает каждому только открытые ему данные: права на базы, процессы и деньги он не расширяет.')} /></Dialog>
      {dialog === 'schedule' && <ScheduleDialog card={card} onClose={() => setDialog(null)} />}
    </div>
  );
}
