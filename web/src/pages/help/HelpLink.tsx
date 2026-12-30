// Вопрос рядом с заголовком: открывает справку об этом экране.
import { CircleHelp } from 'lucide-react';
import { Link, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { topicOf } from './topics';
import './link.css';

export function HelpLink() {
  const [path] = useLocation();
  const topic = topicOf(path);
  if (!topic) return null;
  const text = tr('Справка об этом экране');
  return <Link href={`/help/${topic}`} className="help-link" aria-label={text} title={text}><CircleHelp size={18} aria-hidden="true" /></Link>;
}
