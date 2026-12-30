// Отклики: одно нажатие вместо сообщения «ок». Общие для сообщений и объявлений.
import { Check, Eye, Frown, Heart, Laugh, PartyPopper, SmilePlus, ThumbsUp, type LucideIcon } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { REACTION_IDS, REACTIONS, type Reaction, type ReactionKind } from '@crm/shared/company';
import { api, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Tip } from '../../ui/kit';

const ICONS: Record<ReactionKind, LucideIcon> = { like: ThumbsUp, heart: Heart, done: Check, look: Eye, party: PartyPopper, laugh: Laugh, sad: Frown };
const useReact = (url: string, refresh: string[]) => useSend((b: { kind: ReactionKind; on: boolean }) => api.put(url, b), { refresh });
const mine = (list: Reaction[], kind: ReactionKind, me: string) => !!list.find((r) => r.kind === kind)?.userIds.includes(me);

export function ReactButton({ url, list, refresh, wide }: { url: string; list: Reaction[]; refresh: string[]; /** Со словом, а не только значок. */ wide?: boolean }) {
  const me = useMe().id;
  const [open, setOpen] = useState(false);
  const send = useReact(url, refresh);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{wide ? <button type="button" className="talk-follow"><SmilePlus size={16} /> {tr('Откликнуться')}</button> : <button type="button" className="icon-btn" aria-label={tr('Откликнуться')} title={tr('Откликнуться')}><SmilePlus size={16} /></button>}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="menu react-menu" side="top" align="end" sideOffset={4} collisionPadding={8}>
          {REACTION_IDS.map((k) => { const I = ICONS[k]; const on = mine(list, k, me); return <button key={k} type="button" aria-pressed={on} disabled={send.isPending} onClick={() => { setOpen(false); send.mutate({ kind: k, on: !on }); }}><I size={19} />{tr(REACTIONS[k])}</button>; })}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
export function ReactionList({ url, list, refresh, disabled }: { url: string; list: Reaction[]; refresh: string[]; disabled?: boolean }) {
  const me = useMe().id;
  const d = useDirectory();
  const send = useReact(url, refresh);
  if (!list.length) return null;
  return (
    <div className="reacts">
      {list.map((r) => {
        const I = ICONS[r.kind];
        const on = r.userIds.includes(me);
        const names = r.userIds.slice(0, 12).map((id) => d.user(id)?.name).filter(Boolean).join(', ') + (r.userIds.length > 12 ? '…' : '');
        return <Tip key={r.kind} side="top" text={`${tr(REACTIONS[r.kind])}: ${names}`}><button type="button" className="react" aria-pressed={on} aria-label={tr('{name}: {n}', { name: tr(REACTIONS[r.kind]), n: r.userIds.length })} disabled={disabled || send.isPending} onClick={() => send.mutate({ kind: r.kind, on: !on })}><I size={14} /> {r.userIds.length}</button></Tip>;
      })}
    </div>
  );
}
