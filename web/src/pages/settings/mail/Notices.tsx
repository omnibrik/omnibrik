// Личный кабинет, «Уведомления»: что присылать письмом. Пока почты в системе нет, блок не виден.
import { useRef, useState } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { MyMail } from '@crm/shared/mail';
import { NOTICES, type NoticeKind } from '@crm/shared/notices';
import { api, useGet, useSend } from '../../../app/api';
import { Chips, Toggle } from '../../../ui/kit';
import './mail.css';

const KINDS = Object.keys(NOTICES) as NoticeKind[];
/** С чего начинает тот, кто только включил письма: то, что ждёт именно его. */
const FIRST: NoticeKind[] = ['task', 'approval', 'returned', 'late', 'mention'];

export function MailNotices() {
  const { data } = useGet<MyMail>('/mail/mine');
  const [mine, setMine] = useState<NoticeKind[] | null>(null);
  const save = useSend((kinds: NoticeKind[]) => api.put('/mail/mine', { kinds }), { refresh: ['/mail/mine'] });
  // Несколько быстрых нажатий уходят по очереди, чтобы последнее не обогнало предыдущее.
  const line = useRef<Promise<unknown>>(Promise.resolve());
  if (!data?.ready) return null;
  const kinds = mine ?? data.kinds;
  const put = (next: NoticeKind[]) => {
    setMine(next);
    line.current = line.current.then(() => save.mutateAsync(next)).catch(() => setMine(null));
  };
  return (
    <section className="panel mail-notices">
      {data.address ? (
        <>
          <Toggle on={kinds.length > 0} onChange={(on) => put(on ? FIRST : [])}>{tr('Присылать на почту {address}', { address: data.address })}</Toggle>
          {kinds.length > 0 && (
            <>
              <Chips options={KINDS.map((k) => ({ value: k, label: tr(NOTICES[k]) }))} value={kinds} onChange={(v) => put(v as NoticeKind[])} />
              <p className="hint">{tr('Письмо уходит через минуту и только о том, что вы ещё не прочитали. Несколько уведомлений приходят одним письмом.')}</p>
            </>
          )}
        </>
      ) : <p>{tr('Уведомления можно получать письмом.')} <Link href="/me/security">{tr('Сначала подтвердите свою почту')}</Link></p>}
    </section>
  );
}
