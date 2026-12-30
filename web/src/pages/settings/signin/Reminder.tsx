import { Link } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import './signin.css';

/** Напоминание над страницей, пока до обязательной настройки есть время. */
export function SigninReminder({ since }: { since: string | null | undefined }) {
  if (!since || since <= new Date().toLocaleDateString('en-CA')) return null;
  const date = new Date(`${since}T00:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
  return <p className="signin-note">{tr('С {date} для входа понадобится второй шаг.', { date })} <Link href="/me/security">{tr('Настроить сейчас')}</Link></p>;
}
