import { useMemo } from 'react';
import type { Directory, Me } from '@crm/shared/directory';
import { unpackCurrencies } from '@crm/shared/money';
import { can, isAdmin, type Cap } from '@crm/shared/rights';
import { useGet } from './api';

/** Внутри Shell данные уже загружены, поэтому хуки возвращают их без проверки. */
export const useMe = (): Me => useGet<Me>('/me').data!;
export const useCan = (cap: Cap): boolean => can(useMe().access, cap);
export const useIsAdmin = (): boolean => isAdmin(useMe().access);

const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]));

/** Справочники с быстрым поиском: d.role(id)?.name, d.user(id)?.name. */
export function useDirectory() {
  const data = useGet<Directory>('/directory').data!;
  return useMemo(() => {
    const [roles, teams, users, bases, kinds, processes, categories, accounts] = [
      byId(data.roles), byId(data.teams), byId(data.users), byId(data.bases), byId(data.kinds), byId(data.processes), byId(data.categories), byId(data.accounts),
    ];
    return {
      ...data,
      currencies: unpackCurrencies(data),
      role: (id: string | null | undefined) => (id ? roles.get(id) : undefined),
      team: (id: string | null | undefined) => (id ? teams.get(id) : undefined),
      user: (id: string | null | undefined) => (id ? users.get(id) : undefined),
      base: (id: string | null | undefined) => (id ? bases.get(id) : undefined),
      kind: (id: string | null | undefined) => (id ? kinds.get(id) : undefined),
      process: (id: string | null | undefined) => (id ? processes.get(id) : undefined),
      category: (id: string | null | undefined) => (id ? categories.get(id) : undefined),
      account: (id: string | null | undefined) => (id ? accounts.get(id) : undefined),
    };
  }, [data]);
}
export type DirectoryView = ReturnType<typeof useDirectory>;
