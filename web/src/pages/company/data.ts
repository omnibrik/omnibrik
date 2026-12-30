import { locale, tr } from '@crm/shared/i18n';
import type { ChatCard, Colleague, CompanyUnread, NewsScope } from '@crm/shared/company';
import type { FormField } from '@crm/shared/process';
import type { RowData } from '@crm/shared/fields';
import type { TalkMessage } from '@crm/shared/talk';
import { useLocation } from 'wouter';
import { api, useGet, useSend } from '../../app/api';
import type { DirectoryView } from '../../app/session';

export const usePeople = () => useGet<Colleague[]>('/company/people');
export const useNewsScope = () => useGet<NewsScope>('/news/scope');
export const writesNews = (s: NewsScope | undefined): boolean => !!s && (s.all || s.teams.length > 0);
/** Число у пункта «Компания»: чаты с непрочитанным и важные объявления без подтверждения. */
export const useCompanyUnread = (on = true): number => { const { data } = useGet<CompanyUnread>(on ? '/company/unread' : null); return data ? data.chats + data.news : 0; };
export const chatName = (c: Pick<ChatCard, 'kind' | 'name' | 'userId'>, d: DirectoryView): string =>
  c.kind === 'all' ? tr('Вся компания') : c.kind === 'direct' ? (d.user(c.userId)?.name ?? c.name) || tr('Личный чат') : c.name;
/** ММ-ДД словами. Год берём високосный: иначе 29 февраля стало бы 1 марта. */
export const birthdayText = (day: string): string => new Date(`2024-${day}T12:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
export const dayText = (day: string): string => new Date(`${day}T12:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
/** Через сколько дней день рождения: 0 сегодня. */
export function daysTo(day: string, now = new Date()): number {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const [m, d] = day.split('-').map(Number);
  const next = (year: number) => { const at = new Date(Date.UTC(year, m - 1, d)); return at.getUTCMonth() === m - 1 ? at.getTime() : Date.UTC(year, 1, 28); };
  const at = next(now.getFullYear());
  return Math.round(((at < today ? next(now.getFullYear() + 1) : at) - today) / 86_400_000);
}
export function useWriteTo() {
  const [, go] = useLocation();
  return useSend((userId: string) => api.post<{ id: string }>('/chats/direct', { userId }), { refresh: ['/chats'], onDone: (r) => go(`/company/chats/${r.id}`) });
}
/** Форма запуска из сообщения: текст идёт в первое текстовое поле, файлы в первое поле для файлов. */
export function firstOf(form: FormField[], m: TalkMessage): { data: RowData; labels: Record<string, string> } {
  const text = form.find((f) => f.type === 'long') ?? form.find((f) => f.type === 'text');
  const files = form.find((f) => f.type === 'file');
  return {
    data: { ...(text && m.text ? { [text.id]: text.type === 'text' ? m.text.replace(/\s+/g, ' ').slice(0, 200) : m.text } : {}), ...(files && m.files.length ? { [files.id]: m.files.map((f) => f.id) } : {}) },
    labels: Object.fromEntries(m.files.map((f) => [f.id, f.name])),
  };
}
