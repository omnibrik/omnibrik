// Свой раздел меню.
import { Pencil } from 'lucide-react';
import { Link, useParams } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { SectionCard } from '@crm/shared/section';
import { useGet } from '../../app/api';
import { Empty, Icon, Loading, PageHead } from '../../ui/kit';
import { BlockBody, Grid } from './Page';
import './sections.css';

export function SectionView({ id, home }: { id: string; home?: ReactNodeLike }) {
  const { data, error } = useGet<SectionCard>(`/sections/${id}`);
  if (error) return <Empty title={tr('Раздел не открывается')} text={error.message} />;
  if (!data) return <Loading />;
  return (
    <div className="page vw sb-page">
      <PageHead title={<><Icon name={data.icon} size={22} /> {data.name}</>} actions={data.edit && <Link href={`/settings/sections/${id}`} className="btn"><Pencil size={14} /> {tr('Изменить')}</Link>} />
      {home}
      {data.blocks.length ? <Grid>{data.blocks.map((b) => <section key={b.id} className="sb" data-width={b.width} data-kind={b.kind}><BlockBody block={b} section={id} /></section>)}</Grid>
        : <Empty title={tr('Здесь пока пусто')} text={data.edit ? tr('Добавьте блоки: таблицы, числа, графики, задачи и формы.') : tr('Для вашей роли в этом разделе ещё ничего нет.')}>{data.edit && <Link href={`/settings/sections/${id}`} className="btn primary">{tr('Собрать страницу')}</Link>}</Empty>}
    </div>
  );
}
type ReactNodeLike = import('react').ReactNode;
export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <SectionView key={id} id={id} />;
}
