import { Check, ChevronDown, Plus, X } from 'lucide-react';
import { AlertDialog, Dialog as RDialog, Popover, Select as RSelect, ToggleGroup, Tooltip } from 'radix-ui';
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type RefObject } from 'react';
import { COLORS } from '@crm/shared/directory';
import { tr } from '@crm/shared/i18n';
import { HelpLink } from '../pages/help/HelpLink';
import { useBackCloses } from './back';
import { iconName, ICONS, iconOf } from './icon-set';
import { isTouch } from './media';
import { useTyped } from './unsaved';

export interface Option<T extends string = string> {
  value: T;
  label: string;
  /** Имя цвета из COLORS: рисует точку перед подписью. */
  color?: string;
  /** Значок перед подписью, например логотип канала. */
  icon?: ReactNode;
  hint?: string;
}

/** Кусок текста. color: цвет роли из COLORS. */
export interface Part {
  text: string;
  color?: string;
}
/** Текст, в котором названия ролей выделены их цветом. */
export function Parts({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.color ? (
          <b key={i} className="who" data-color={p.color}>
            {p.text}
          </b>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

type SideName = 'top' | 'bottom' | 'left' | 'right';

export function Tip({ text, side = 'bottom', children }: { text: string; side?: SideName; children: ReactNode }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tip" side={side} sideOffset={6} collisionPadding={8}>
          {text}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function IconButton({
  label,
  side,
  children,
  ...rest
}: { label: string; side?: SideName } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <Tip text={label} side={side}>
      <button type="button" className="icon-btn" aria-label={label} {...rest}>
        {children}
      </button>
    </Tip>
  );
}

export function Field({ q, hint, children }: { q: string; hint?: string; children: ReactNode }) {
  return (
    <section className="field" role="group" aria-label={q}>
      <h3>{q}</h3>
      {hint && <p className="hint">{hint}</p>}
      {children}
    </section>
  );
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  placeholder = tr('Выберите'),
}: {
  value: T | null;
  options: Option<T>[];
  onChange: (value: T) => void;
  label: string;
  placeholder?: string;
}) {
  const picked = options.find((o) => o.value === value);
  return (
    <RSelect.Root value={picked ? picked.value : ''} onValueChange={(v) => v && onChange(v as T)}>
      <RSelect.Trigger className="input select" aria-label={label} data-empty={picked ? undefined : true}>
        <RSelect.Value placeholder={placeholder}>
          {picked && (
            <span className="select-value">
              {picked.color && <i className="dot" data-color={picked.color} />}
              {picked.icon}
              {picked.label}
            </span>
          )}
        </RSelect.Value>
        <RSelect.Icon className="select-arrow">
          <ChevronDown size={16} />
        </RSelect.Icon>
      </RSelect.Trigger>
      <RSelect.Portal>
        <RSelect.Content className="menu" position="popper" sideOffset={4} collisionPadding={8}>
          <RSelect.Viewport>
            {options.map((o) => (
              <RSelect.Item key={o.value} value={o.value} className="menu-item">
                {o.color && <i className="dot" data-color={o.color} />}
                {o.icon}
                <span>
                  <RSelect.ItemText>{o.label}</RSelect.ItemText>
                  {o.hint && <small>{o.hint}</small>}
                </span>
                <RSelect.ItemIndicator className="menu-check">
                  <Check size={15} />
                </RSelect.ItemIndicator>
              </RSelect.Item>
            ))}
          </RSelect.Viewport>
        </RSelect.Content>
      </RSelect.Portal>
    </RSelect.Root>
  );
}

export function TextField({
  value,
  onChange,
  label,
  placeholder,
  long,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  long?: boolean;
}) {
  const props = {
    className: 'input',
    value,
    placeholder,
    'aria-label': label,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
  };
  return long ? <textarea rows={2} {...props} /> : <input type="text" {...props} />;
}

export function NumberField({
  value,
  onChange,
  label,
  min = 1,
  max = 100000,
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  min?: number;
  max?: number;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      className="input num"
      inputMode="numeric"
      aria-label={label}
      value={text}
      onChange={(e) => {
        const clean = e.target.value.replace(/\D/g, '').slice(0, Math.max(6, String(max).length));
        setText(clean);
        const n = Number(clean);
        if (clean && n >= min && n <= max) onChange(n);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

/** Кнопки, из которых можно выбрать несколько. label: о чём этот выбор, для тех, кто слушает экран: подпись рядом с кнопками сама к ним не относится. */
export function Chips<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label?: string;
  options: Option<T>[];
  value: T[];
  onChange: (value: T[]) => void;
}) {
  return (
    <div className="chips" role={label && 'group'} aria-label={label}>
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            className="chip"
            aria-pressed={on}
            onClick={() =>
              onChange(options.map((x) => x.value).filter((v) => (v === o.value ? !on : value.includes(v))))
            }
          >
            {o.color && <i className="dot" data-color={o.color} />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function Radios<T extends string>({
  label,
  options,
  value,
  onChange,
  extra,
}: {
  label: string;
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Уточняющие настройки под выбранным вариантом. */
  extra?: Partial<Record<T, ReactNode>>;
}) {
  return (
    <div className="radios" role="radiogroup" aria-label={label}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <div key={o.value} className="radio" data-on={on || undefined}>
            <label>
              <input type="radio" name={label} checked={on} onChange={() => onChange(o.value)} />
              <span>
                {o.label}
                {o.hint && <small>{o.hint}</small>}
              </span>
            </label>
            {on && extra?.[o.value] && <div className="radio-extra">{extra[o.value]}</div>}
          </div>
        );
      })}
    </div>
  );
}

export function Toggle({ on, onChange, children }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <ToggleGroup.Root
      type="single"
      className="segmented"
      aria-label={label}
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
    >
      {options.map((o) => (
        <ToggleGroup.Item key={o.value} value={o.value} title={o.hint}>
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

/** Значок по имени из данных. */
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const I = iconOf(name);
  return <I size={size} aria-hidden="true" />;
}

export const Loading = () => (
  <div className="loading" role="status">
    <span className="spinner" /> {tr('Загружаем…')}
  </div>
);

/** Пустое место всегда объясняет, что делать дальше. */
export function Empty({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {text && <p>{text}</p>}
      {children}
    </div>
  );
}

/** Заголовок страницы. actions: кнопки справа, главная из них одна. */
export function PageHead({ title, about, actions }: { title: ReactNode; about?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <div className="page-title"><h1>{title}</h1><HelpLink /></div>
        {about && <p className="hint">{about}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

/** Закрытое окно возвращает фокус туда, откуда его открыли: иначе с клавиатуры пришлось бы идти от начала страницы. */
export function useFocusBack(open: boolean, /** Куда, если до этого нажали мимо полей. */ inside?: RefObject<HTMLElement | null>) {
  const from = useRef<HTMLElement | null>(null);
  const was = useRef(false);
  // Прямо во время отрисовки: поле с autoFocus заберёт фокус раньше любого эффекта.
  if (open && !was.current) {
    const now = document.activeElement as HTMLElement | null;
    // Пункт меню исчезает вместе с меню, поэтому запоминаем кнопку, которая его открыла.
    const menu = now?.closest('[role=menu]');
    from.current = menu ? document.getElementById(menu.getAttribute('aria-labelledby') ?? '') : now;
  }
  was.current = open;
  return (e: Event) => {
    e.preventDefault();
    if (from.current?.isConnected && from.current !== document.body) from.current.focus();
    else inside?.current?.focus();
  };
}

/** Чем окно переспрашивает перед закрытием. */
export interface Asks {
  title: string;
  text: string;
  stay: string;
  leave: string;
}
/** Окно. Если в его форме что-то ввели, закрыть мимо кнопки молча нельзя: окно переспросит. Форма, которая сохраняет себя сама, ставит на <form> data-kept. */
export function Dialog({
  open,
  onOpenChange,
  title,
  about,
  wide,
  side,
  firm,
  asks,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  about?: string;
  wide?: boolean;
  /** В окне идёт дело, и человек уходит от него, например за телефоном: щелчок мимо окно не закрывает. */
  firm?: boolean;
  /** Закрытие это дело прервёт: сначала окно переспросит этими словами. */
  asks?: Asks;
  /** Панель справа на всю высоту вместо окна по центру: для карточек. */
  side?: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const typed = useTyped(box, open);
  const [asking, setAsking] = useState(false);
  const [turn, setTurn] = useState(0);
  const back = useFocusBack(open);
  // Пока человек думал над вопросом, дело закончилось само: прерывать больше нечего.
  const over = asking && !asks && !typed.lost();
  useEffect(() => { if (over) setAsking(false); }, [over]);
  // Окно поверх окна: нижнее успевает вернуть фокус себе, и поле с autoFocus его теряет. Без этого фокус достался бы крестику.
  const wish = useRef<HTMLElement | null>(null);
  const start = (e: Event) => {
    if (!wish.current || !box.current?.contains(wish.current)) return;
    e.preventDefault();
    wish.current.focus();
  };
  const keeps = () => !!asks || typed.lost();
  const change = (next: boolean) => (!next && keeps() ? setAsking(true) : onOpenChange(next));
  useBackCloses(open, () => { if (keeps()) setTurn((n) => n + 1); change(false); }, turn);
  return (
    <RDialog.Root open={open} onOpenChange={change}>
      <RDialog.Portal>
        <RDialog.Overlay className="shade" />
        <RDialog.Content ref={box} className={side ? 'drawer' : 'dialog'} data-wide={wide || undefined} aria-describedby={undefined} onOpenAutoFocus={start} onCloseAutoFocus={back} onInteractOutside={(e) => { if (firm) e.preventDefault(); }} onFocus={(e) => { wish.current ??= e.target; }} {...typed.events}>
          <header className="dialog-head">
            <RDialog.Title>{title}</RDialog.Title>
            <RDialog.Close asChild>
              <button type="button" className="icon-btn" aria-label={tr('Закрыть')}>
                <X size={18} />
              </button>
            </RDialog.Close>
          </header>
          {about && <p className="hint">{about}</p>}
          {children}
          <Leave open={asking} asks={asks} box={box} onStay={() => setAsking(false)} onLeave={() => { setAsking(false); onOpenChange(false); }} />
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

const Leave = ({ open, asks, box, onStay, onLeave }: { open: boolean; asks?: Asks; box: RefObject<HTMLElement | null>; onStay: () => void; onLeave: () => void }) => {
  const back = useFocusBack(open, box);
  return <AlertDialog.Root open={open} onOpenChange={(o) => !o && onStay()}>
    <AlertDialog.Portal>
      <AlertDialog.Overlay className="shade" />
      <AlertDialog.Content className="dialog" aria-describedby={undefined} onCloseAutoFocus={back}>
        <AlertDialog.Title>{asks?.title ?? tr('Закрыть без сохранения?')}</AlertDialog.Title>
        <p className="hint">{asks?.text ?? tr('То, что вы ввели в этом окне, пропадёт.')}</p>
        <div className="dialog-actions">
          <AlertDialog.Cancel className="btn">{asks?.stay ?? tr('Остаться')}</AlertDialog.Cancel>
          <AlertDialog.Action className="btn danger" onClick={onLeave}>{asks?.leave ?? tr('Закрыть')}</AlertDialog.Action>
        </div>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>;
};

/** Кнопка с подтверждением. Только для того, что нельзя вернуть. */
export function ConfirmButton({
  children,
  title,
  text,
  confirm,
  onConfirm,
  className = 'btn',
  disabled,
  calm,
}: {
  children: ReactNode;
  title: string;
  text?: string;
  confirm: string;
  /** Подтверждают обычное действие, а не потерю: кнопка не красная. */
  calm?: boolean;
  onConfirm: () => void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger asChild>
        <button type="button" className={className} disabled={disabled}>
          {children}
        </button>
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="shade" />
        <AlertDialog.Content className="dialog" aria-describedby={undefined}>
          <AlertDialog.Title>{title}</AlertDialog.Title>
          {text && <p className="hint">{text}</p>}
          <div className="dialog-actions">
            <AlertDialog.Cancel className="btn">{tr('Отмена')}</AlertDialog.Cancel>
            <AlertDialog.Action className={calm ? 'btn primary' : 'btn danger'} onClick={onConfirm}>
              {confirm}
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

/** Длиннее рисовать тяжело, и читать такой список никто не станет: дальше помогает поиск. */
const MOST = 400;
/** Выбор с поиском: для сотрудников, строк других баз и длинных списков. */
export function Picker({
  label,
  value,
  options,
  onChange,
  onSearch,
  onAdd,
  match,
  multiple,
  required,
  placeholder = tr('Выберите'),
  loading,
}: {
  label: string;
  value: string[];
  options: Option[];
  onChange: (value: string[]) => void;
  /** Если задан, искать должен сервер, а options это найденное. */
  onSearch?: (text: string) => void;
  /** Искали и не нашли: набранное можно добавить новой записью, не уходя из формы. */
  onAdd?: (text: string) => void;
  /** Свой поиск по списку, например валюты по стране. Без него ищем в подписи. */
  match?: (options: Option[], text: string) => Option[];
  multiple?: boolean;
  /** Значение всегда есть: кнопки «Очистить» нет. */
  required?: boolean;
  placeholder?: string;
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [cursor, setCursor] = useState(0);
  const listId = useId();
  /** Стрелками можно уйти за край списка: выбранное должно оставаться на виду. */
  const walk = (next: number) => {
    setCursor(next);
    document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' });
  };
  const words = text.trim().toLowerCase();
  const shown = onSearch || !words ? options : match ? match(options, words) : options.filter((o) => o.label.toLowerCase().includes(words));
  const picked = value.map((id) => options.find((o) => o.value === id)?.label ?? '…');
  const choose = (id: string) => {
    if (multiple) onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
    else {
      onChange([id]);
      setOpen(false);
    }
  };
  const search = (next: string) => {
    setText(next);
    setCursor(0);
    onSearch?.(next);
  };
  return (
    <Popover.Root open={open} onOpenChange={(o) => { setOpen(o); if (!o) search(''); }}>
      <div className="picker">
        <Popover.Trigger asChild>
          <button type="button" className="input select" aria-label={label} data-empty={value.length ? undefined : true}>
            <span>{value.length ? picked.join(', ') : placeholder}</span>
            <ChevronDown size={16} className="select-arrow" />
          </button>
        </Popover.Trigger>
        {value.length > 0 && !required && (
          <button type="button" className="icon-btn" aria-label={tr('Очистить: {label}', { label })} onClick={() => onChange([])}>
            <X size={15} />
          </button>
        )}
      </div>
      <Popover.Portal>
        <Popover.Content className="menu picker-menu" align="start" sideOffset={4} collisionPadding={8} onOpenAutoFocus={(e) => {
          // На телефоне клавиатура закрыла бы половину списка: искать начинают касанием.
          if (isTouch()) e.preventDefault();
        }}>
          <input
            className="input"
            placeholder={tr('Найти')}
            aria-label={tr('Найти: {label}', { label })}
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={shown.length ? `${listId}-${cursor}` : undefined}
            value={text}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') walk(Math.max(0, Math.min(cursor + 1, Math.min(shown.length, MOST) - 1)));
              else if (e.key === 'ArrowUp') walk(Math.max(cursor - 1, 0));
              else if (e.key === 'Enter' && shown[cursor]) choose(shown[cursor].value);
              else return;
              e.preventDefault();
            }}
          />
          <div className="picker-list" id={listId} role="listbox" aria-label={label} aria-multiselectable={multiple || undefined}>
            {shown.slice(0, MOST).map((o, i) => (
              <button
                key={o.value}
                id={`${listId}-${i}`}
                type="button"
                role="option"
                aria-selected={value.includes(o.value)}
                className="menu-item"
                data-highlighted={i === cursor || undefined}
                onMouseMove={() => setCursor(i)}
                onClick={() => choose(o.value)}
              >
                {o.color && <i className="dot" data-color={o.color} />}
                <span>
                  {o.label}
                  {o.hint && <small>{o.hint}</small>}
                </span>
                {value.includes(o.value) && <Check size={15} className="menu-check" />}
              </button>
            ))}
            {shown.length > MOST && <p className="hint pad">{tr('Показаны первые {n} из {all}. Чтобы найти остальное, наберите часть названия', { n: MOST, all: shown.length })}</p>}
            {!shown.length && <p className="hint pad">{loading ? tr('Ищем…') : onAdd && !words ? tr('Пока пусто. Напишите название, и его можно будет добавить.') : tr('Ничего не нашлось')}</p>}
          </div>
          {onAdd && !loading && words && !shown.some((o) => o.label.trim().toLowerCase() === words) && (
            <button type="button" className="menu-item" onClick={() => { onAdd(text.trim()); setOpen(false); search(''); }}><Plus size={15} aria-hidden="true" /><span>{tr('Добавить «{name}»', { name: text.trim() })}</span></button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const COLOR_NAMES: Record<string, string> = {
  slate: tr('Серый'), blue: tr('Синий'), teal: tr('Бирюзовый'), green: tr('Зелёный'), gold: tr('Золотой'), orange: tr('Оранжевый'), red: tr('Красный'), pink: tr('Розовый'),
  violet: tr('Фиолетовый'), indigo: tr('Индиго'), brown: tr('Коричневый'), cyan: tr('Голубой'),
};
export function ColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <div className="swatches" role="radiogroup" aria-label={tr('Цвет')}>
      {COLORS.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={c === value} aria-label={COLOR_NAMES[c]} title={COLOR_NAMES[c]} data-color={c} onClick={() => onChange(c)} />
      ))}
    </div>
  );
}
export function IconPicker({ value, onChange }: { value: string; onChange: (icon: string) => void }) {
  return (
    <div className="icon-grid" role="radiogroup" aria-label={tr('Значок')}>
      {Object.entries(ICONS).map(([name, I]) => (
        <button key={name} type="button" role="radio" aria-checked={name === value} aria-label={iconName(name)} title={iconName(name)} onClick={() => onChange(name)}>
          <I size={18} />
        </button>
      ))}
    </div>
  );
}

/** Цветная метка: статус, роль, вариант списка. */
export const Pill = ({ color = 'slate', children }: { color?: string; children: ReactNode }) => (
  <span className="pill" data-color={color}>{children}</span>
);
/** photo: id файла с фотографией. Без неё первая буква имени. */
export const Avatar = ({ name, photo }: { name: string; photo?: string | null }) =>
  photo ? <img className="avatar" src={`/api/files/${photo}`} alt="" loading="lazy" /> : <span className="avatar" aria-hidden="true">{name.trim().slice(0, 1).toUpperCase()}</span>;