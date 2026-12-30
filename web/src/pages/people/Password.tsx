import { Copy } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../app/api';
import { Dialog, Empty, Loading, PageHead } from '../../ui/kit';
import { say } from '../../ui/toast';
import { Invite } from '../settings/mail/Invite';

export interface Fresh {
  name: string;
  login: string;
  password: string;
}
export function FreshPassword({ fresh }: { fresh: Fresh }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(tr('Адрес: {origin}\nЛогин: {login}\nВременный пароль: {password}', { origin: location.origin, login: fresh.login, password: fresh.password }));
      say(tr('Скопировано'));
    } catch {
      say(tr('Браузер не дал скопировать. Выделите пароль и скопируйте вручную'));
    }
  };
  return (
    <>
      <dl className="fresh">
        <div><dt>{tr('Логин')}</dt><dd>{fresh.login}</dd></div>
        <div><dt>{tr('Временный пароль')}</dt><dd>{fresh.password}</dd></div>
      </dl>
      <p className="hint">{tr('Больше этот пароль нигде не показывается. Передайте его лично: при первом входе система попросит придумать свой.')}</p>
      <button type="button" className="btn" onClick={copy}><Copy size={15} /> {tr('Скопировать всё')}</button>
      <Invite login={fresh.login} />
    </>
  );
}
export function PasswordDialog({ fresh, onClose }: { fresh: Fresh | null; onClose: () => void }) {
  return (
    <Dialog open={!!fresh} onOpenChange={(o) => !o && onClose()} title={tr('Вход для сотрудника {name}', { name: fresh?.name ?? '' })}>
      {fresh && <FreshPassword fresh={fresh} />}
    </Dialog>
  );
}

/** Ссылка из уведомления: пароль сотрудника, которого создал процесс. */
export function SlipPage({ id }: { id: string }) {
  const [fresh, setFresh] = useState<Fresh | null>(null);
  const slip = useGet<{ name: string; login: string }>(fresh ? null : `/password-slips/${id}`, { retry: false });
  const open = useSend(() => api.post<Fresh>(`/password-slips/${id}/open`), { onDone: setFresh });
  if (fresh) {
    return (
      <div className="page narrow">
        <PageHead title={fresh.name} about={tr('Вход создан')} />
        <div className="stack"><FreshPassword fresh={fresh} /></div>
      </div>
    );
  }
  if (slip.error) return <Empty title={tr('Пароль недоступен')} text={slip.error.message}><Link href="/people" className="btn">{tr('К сотрудникам')}</Link></Empty>;
  if (!slip.data) return <Loading />;
  return (
    <div className="page narrow">
      <PageHead title={slip.data.name} about={tr('Вход создан, логин {login}', { login: slip.data.login })} />
      <div className="stack">
        <p>{tr('Временный пароль можно посмотреть один раз. Откройте его, когда будете готовы записать или передать.')}</p>
        <button type="button" className="btn primary" disabled={open.isPending} onClick={() => open.mutate()}>{tr('Показать пароль')}</button>
      </div>
    </div>
  );
}
