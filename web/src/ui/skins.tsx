// Плитки выбора темы с живым образцом. Ими выбирают тему компании в настройках и свою в личном кабинете.
import { Check } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import type { Color } from '@crm/shared/directory';
import { tr } from '@crm/shared/i18n';
import { SKINS, type SkinId } from '@crm/shared/skins';
import { useTheme } from '../app/theme';
import { ColorPicker } from './kit';
import './skins.css';

const BARS = [45, 70, 55, 100, 80];
/** Меню, карточка с числом, столбики и кнопка. Картинок нет: data-skin и data-theme ставят образцу те же переменные, что и всей странице. */
function Sample({ skin }: { skin: SkinId }) {
  const { dark } = useTheme();
  return (
    <span className="skin-view" data-skin={skin} data-theme={dark ? 'dark' : 'light'} aria-hidden="true">
      <span className="skin-nav"><i /><i data-on="" /><i /><i /></span>
      <span className="skin-page">
        <span className="skin-card skin-number"><b>128</b><i /></span>
        <span className="skin-card skin-bars">{BARS.map((h) => <i key={h} style={{ height: `${h}%` }} />)}</span>
        <span className="skin-line"><i /><i /></span>
        <span className="skin-btn"><i /></span>
      </span>
    </span>
  );
}

export interface SkinOption<T extends string> {
  value: T;
  /** Чем рисовать образец. */
  skin: SkinId;
  /** Без неё название самой темы. */
  name?: string;
  about?: string;
}
export function SkinTiles<T extends string>({ label, options, value, onChange }: { label: string; options: SkinOption<T>[]; value: T; onChange: (value: T) => void }) {
  return (
    <RadioGroup.Root className="skins" aria-label={label} value={value} onValueChange={(v) => onChange(v as T)}>
      {options.map((o) => (
        <RadioGroup.Item key={o.value} value={o.value} className="skin-tile">
          <Sample skin={o.skin} />
          <span className="skin-name">{o.name ?? tr(SKINS[o.skin].name)}<RadioGroup.Indicator asChild><Check size={16} aria-hidden="true" /></RadioGroup.Indicator></span>
          <small>{o.about ?? tr(SKINS[o.skin].about)}</small>
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}

/** Цвет выделения: один из палитры или родной. none: чей он тогда. */
export function AccentPicker({ value, none, onChange }: { value: Color | null; none: string; onChange: (color: Color | null) => void }) {
  return (
    <div className="skin-accent">
      <button type="button" className="chip" aria-pressed={!value} onClick={() => onChange(null)}>{none}</button>
      <ColorPicker value={value ?? ''} onChange={(c) => onChange(c as Color)} />
    </div>
  );
}
