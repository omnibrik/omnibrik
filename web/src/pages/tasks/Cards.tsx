// Короткий список задач: на главной и в блоке раздела.
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import '../sections/sections.css';
import { Due } from './parts';

export interface Card { id: string; kind: string; title: string; requestNo: number; requestTitle: string; assigneeId: string | null; dueAt: string | null }
export function TaskCards({ list, now }: { list: Card[]; now: number }) {
  return <ul className="sb-list">{list.map((c) => <li key={c.id}><Link href={`/tasks/${c.id}`}><span><b>{c.title}</b><small>{tr('№ {requestNo}. {requestTitle}', { requestNo: c.requestNo, requestTitle: c.requestTitle })}</small></span><Due at={c.dueAt} now={now} /></Link></li>)}</ul>;
}
