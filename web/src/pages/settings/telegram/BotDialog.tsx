// Подключение бота: токен из BotFather, для кого он и как получает сообщения.
import { ExternalLink } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import { BOT_KINDS, type BotKind, type BotMode, type BotView } from '@crm/shared/telegram';
import { api, useSend } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { ConfirmButton, Dialog, Radios, Select } from '../../../ui/kit';
import './telegram.css';

const REFRESH = ['/telegram', '/directory', '/channels', '/inbox/channels', '/signin', '/settings/signin'];

export function BotDialog({ bot, hooks, onClose, onSaved }: { bot: BotView | null; hooks: boolean; onClose: () => void; onSaved: (id: string, first: boolean) => void }) {
  const d = useDirectory();
  const [token, setToken] = useState('');
  const [kind, setKind] = useState<BotKind>(bot?.kind ?? 'staff');
  const [name, setName] = useState(bot?.name ?? '');
  const [teamId, setTeamId] = useState<string | null>(bot?.teamId ?? null);
  const [greeting, setGreeting] = useState(bot?.greeting ?? '');
  const [mode, setMode] = useState<BotMode>(bot?.mode ?? 'poll');
  const save = useSend((take: boolean) => {
    if (!bot) return api.post<{ id?: string }>('/telegram/bots', { token: token.trim(), kind, name: name.trim(), teamId, greeting, take });
    // Меняем только то, что поменял человек: смена токена, команды и способа приёма просит подтвердить, что это он.
    return api.patch<{ id?: string }>(`/telegram/bots/${bot.id}`, {
      ...(name.trim() ? { name: name.trim() } : {}), greeting, ...(teamId === bot.teamId ? {} : { teamId }), ...(mode === bot.mode ? {} : { mode }), ...(token.trim() ? { token: token.trim(), take } : {}),
    });
  }, { refresh: REFRESH, done: bot ? tr('Сохранено') : tr('Бот подключён'), onDone: (r) => onSaved(bot?.id ?? r.id!, !bot) });
  const off = useSend(() => api.del(`/telegram/bots/${bot!.id}`), { refresh: REFRESH, done: tr('Бот отключён'), onDone: onClose });
  const { error } = save;
  const taken = error?.code === 'taken';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={bot ? bot.name : tr('Подключить бота')}>
      <form className="tg-form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(false); }}>
        {!bot && (
          <ol className="tg-steps">
            <li>{tr('Откройте в Телеграме')} <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather <ExternalLink size={13} /></a></li>
            <li>{tr('Отправьте ему команду /newbot и придумайте боту имя')}</li>
            <li>{tr('Скопируйте токен из ответа и вставьте сюда')}</li>
          </ol>
        )}
        <label className="input-field">
          <span>{tr('Токен')}</span>
          <input className="input" type="password" autoComplete="off" autoFocus={!bot || !bot.hasToken} required={!bot} spellCheck={false} placeholder={bot?.hasToken ? tr('Оставить прежний') : '123456789:AA…'} value={token} onChange={(e) => { setToken(e.target.value); save.reset(); }} aria-invalid={!!error?.fields.token || undefined} />
          <small className="hint">{tr('Хранится зашифрованным. Посмотреть его потом нельзя, только заменить.')}</small>
          {error?.fields.token && <small className="form-error" role="alert">{error.fields.token}</small>}
        </label>
        {!bot && <Radios label={tr('Для кого бот')} value={kind} options={(Object.keys(BOT_KINDS) as BotKind[]).map((k) => ({ value: k, label: tr(BOT_KINDS[k].name), hint: tr(BOT_KINDS[k].about) }))} onChange={setKind} />}
        {kind === 'staff' && d.teams.length > 0 && (
          <div className="input-field"><span>{tr('Кто может его подключить')}</span><Select label={tr('Кто может его подключить')} value={teamId ?? '-'} options={[{ value: '-', label: tr('Все сотрудники') }, ...d.teams.map((x) => ({ value: x.id, label: tr('Команда «{name}»', { name: x.name }) }))]} onChange={(v) => setTeamId(v === '-' ? null : v)} /></div>
        )}
        <label className="input-field"><span>{tr('Название для своих')}</span><input className="input" maxLength={80} placeholder={tr('Как в Телеграме')} value={name} onChange={(e) => setName(e.target.value)} />{error?.fields.name && <small className="form-error" role="alert">{error.fields.name}</small>}</label>
        {kind === 'client' && <label className="input-field"><span>{tr('Приветствие')}</span><textarea className="input" rows={3} maxLength={3500} placeholder={tr('Здравствуйте! Напишите, чем помочь.')} value={greeting} onChange={(e) => setGreeting(e.target.value)} /><small className="hint">{tr('Это сообщение видит каждый, кто открыл бота.')}</small></label>}
        {bot?.hasToken && (hooks || bot.mode === 'hook') && (
          <Radios label={tr('Как приходят сообщения')} value={mode} options={[{ value: 'poll', label: tr('CRM спрашивает сама'), hint: tr('Работает везде, настраивать ничего не нужно') }, { value: 'hook', label: tr('Приносит Телеграм'), hint: tr('Веб-хук: нужен адрес CRM, открытый из интернета по https') }]} onChange={setMode} />
        )}
        {error && !Object.keys(error.fields).length && <p className="form-error" role="alert">{error.message}</p>}
        <div className="dialog-actions">
          {bot && <ConfirmButton title={tr('Отключить бота «{name}»?', { name: bot.name })} text={bot.kind === 'staff' ? tr('Уведомления в Телеграм через него прекратятся, токен сотрётся. Привязки сотрудников сохранятся.') : tr('Клиенты больше не смогут ему писать, токен сотрётся. Переписка останется.')} confirm={tr('Отключить')} disabled={off.isPending} onConfirm={() => off.mutate()}>{tr('Отключить')}</ConfirmButton>}
          {taken ? <button type="button" className="btn primary" disabled={save.isPending} onClick={() => save.mutate(true)}>{tr('Забрать бота сюда')}</button> : <button className="btn primary" disabled={save.isPending}>{save.isPending ? tr('Проверяем…') : bot ? tr('Сохранить') : tr('Подключить')}</button>}
        </div>
        {off.error && <p className="form-error" role="alert">{off.error.message}</p>}
      </form>
    </Dialog>
  );
}
