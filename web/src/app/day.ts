// День из адреса страницы: «?day=2026-12-30». В ссылке из уведомления он верный, но адрес правят и руками.
import { useSearch } from 'wouter';
import { parseDate } from '@crm/shared/fields';

/** Негодный или слишком далёкий день не берём: от него экран считает недели и месяцы. */
export function useAskedDay(): string | undefined {
  const day = new URLSearchParams(useSearch()).get('day');
  return day && /^(19|20|21)\d\d-/.test(day) && parseDate(day) === day ? day : undefined;
}
