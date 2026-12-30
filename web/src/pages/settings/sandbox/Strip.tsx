// Полоса сверху: пока она видна, вы в пробной копии. Стоит над всеми страницами, даже над входом и страницами для клиентов.
import { ChevronDown, Clock, FlaskConical, LogOut, Rocket, Send, UserRound } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import type { Me } from '@crm/shared/directory';
import { tr } from '@crm/shared/i18n';
import type { CopyInside } from '@crm/shared/sandbox';
import { useGet } from '../../../app/api';
import { leaveCopy, setAhead } from '../../../app/place';
import { Dialog } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { byRole, Check, copyTime, JUMPS, useEnter, useJump } from './Check';
import { Sent } from './Sent';
import './sandbox.css';

const leave = (to?: string) => void leaveCopy(to).catch((e: Error) => say(e.message));

export function CopyStrip() {
  const { data, error } = useGet<CopyInside>('/copy/inside');
  const me = useGet<Me>('/me').data;
  const { enter, busy } = useEnter();
  const jump = useJump();
  const [open, setOpen] = useState<'check' | 'sent' | null>(null);
  const [path] = useLocation();
  useEffect(() => setOpen(null), [path]);
  // Часы могли перевести в соседней вкладке.
  useEffect(() => { if (data) setAhead(data.shift); }, [data]);
  return (
    <aside className="copy-strip" aria-label={tr('Пробная копия')}>
      <FlaskConical size={18} aria-hidden="true" />
      <p><b>{tr('Пробная копия.')}</b> <span>{error ? error.message : tr('Клиенты и сотрудники этого не видят')}</span></p>
      {data && (
        <>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger className="copy-wide" disabled={busy}><UserRound size={16} /> {me ? me.name : tr('Войти как')} <ChevronDown size={14} /></DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" align="end" sideOffset={4} collisionPadding={8}>
                <DropdownMenu.Label className="menu-title">{tr('Войти как')}</DropdownMenu.Label>
                {byRole(data.people).map(({ role, person }) => <DropdownMenu.Item key={role} className="menu-item" onSelect={() => enter(person.id)}><span>{role}<small>{person.name}</small></span></DropdownMenu.Item>)}
                <DropdownMenu.Item className="menu-item" onSelect={() => setOpen('check')}>{tr('Выбрать сотрудника')}</DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger className="copy-wide" disabled={jump.isPending}><Clock size={16} /> {copyTime(data.shift)} <ChevronDown size={14} /></DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" align="end" sideOffset={4} collisionPadding={8}>
                <DropdownMenu.Label className="menu-title">{tr('Прошло времени')}</DropdownMenu.Label>
                {JUMPS.map(([hours, name]) => <DropdownMenu.Item key={hours} className="menu-item" onSelect={() => jump.mutate(hours)}>+ {tr(name)}</DropdownMenu.Item>)}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <button type="button" className="copy-wide" onClick={() => setOpen('sent')}><Send size={16} /> {tr('Что было бы отправлено')}{data.waiting > 0 && <b className="copy-count">{data.waiting}</b>}</button>
          <button type="button" className="copy-narrow" onClick={() => setOpen('check')}>{tr('Проверить')}{data.waiting > 0 && <b className="copy-count">{data.waiting}</b>}</button>
          <button type="button" className="copy-deploy" onClick={() => leave('/settings/sandbox/deploy')}><Rocket size={16} /> {tr('Внедрить')}</button>
        </>
      )}
      <button type="button" onClick={() => leave()}><LogOut size={16} /> {tr('Выйти')}</button>
      <Dialog side open={open !== null} onOpenChange={(on) => !on && setOpen(null)} title={open === 'sent' ? tr('Что было бы отправлено') : tr('Проверка в копии')}>
        {open === 'sent' && data ? <Sent inside={data} alone /> : (
          <>
            <Check />
            <button type="button" className="btn copy-more" onClick={() => leave('/settings/sandbox/deploy')}><Rocket size={16} /> {tr('Выйти и внедрить')}</button>
          </>
        )}
      </Dialog>
    </aside>
  );
}
