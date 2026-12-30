// Статья внутри инструкции к шагу. Если она сотруднику закрыта, видно только это, без названия.
import { ExternalLink } from 'lucide-react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { articleUrl, type KbArticle } from '@crm/shared/knowledge';
import { useGet } from '../../app/api';
import { Loading } from '../../ui/kit';
import { PageText } from './Text';

export default function ArticlePart({ id }: { id: string }) {
  const { data, error } = useGet<KbArticle>(`/knowledge/articles/${id}`);
  if (error) return <p className="hint">{error.status === 404 ? tr('К инструкции приложена статья, но она вам не открыта. Попросите руководителя открыть её раздел.') : error.message}</p>;
  if (!data) return <Loading />;
  return (
    <section className="kb-part">
      <header><h4>{data.title}</h4><Link href={articleUrl(id)} className="link">{tr('Открыть в базе знаний')} <ExternalLink size={13} /></Link></header>
      <PageText text={data.version === null ? (data.draft?.text ?? '') : data.text} links={data.links} />
    </section>
  );
}
