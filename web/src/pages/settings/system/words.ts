import { locale, tr } from '@crm/shared/i18n';

const MB = 1024 ** 2;
const number = (n: number) => n.toLocaleString(locale(), { maximumFractionDigits: 1 });
export const size = (bytes: number): string => (bytes >= 1024 * MB ? tr('{n} ГБ', { n: number(bytes / 1024 / MB) }) : bytes >= MB ? tr('{n} МБ', { n: number(bytes / MB) }) : tr('меньше 1 МБ'));
/** 5 января, 03:00. Год только у прошлогоднего. */
export const when = (at: string): string => {
  const d = new Date(at);
  return d.toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
};
export const day = (at: string): string => new Date(at).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });
