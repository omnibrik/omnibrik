// Ссылка на заявку или статью показывается карточкой. Кому объект закрыт, тот видит только сам адрес.
import { Link } from 'wouter';
import type { LinkCard } from '@crm/shared/company';
import { articleOf } from '@crm/shared/knowledge';
import { useGet } from '../../app/api';
import { Icon, Pill } from '../../ui/kit';
import { ownPage, urlsOf } from './parts';

const REQUEST = /^\/requests\/[0-9a-f-]{36}$/;
const MOST = 3;
function Card({ link }: { link: string }) {
  const { data } = useGet<LinkCard>(`/company/card?link=${link}`, { staleTime: 60_000, retry: false });
  if (!data) return null;
  return <Link href={data.link} className="link-card"><Icon name={data.icon} /><span><b>{data.title}</b><small>{data.about}</small></span>{data.status && <Pill color={data.status.color}>{data.status.name}</Pill>}</Link>;
}
export function LinkCards({ text }: { text: string }) {
  const links = [...new Set(urlsOf(text).flatMap((u) => ownPage(u)?.replace(/[?#].*$/, '') ?? []))].filter((p) => REQUEST.test(p) || articleOf(p)).slice(0, MOST);
  return <>{links.map((l) => <Card key={l} link={l} />)}</>;
}
