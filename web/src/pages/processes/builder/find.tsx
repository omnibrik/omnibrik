// Поиск по шагам: в списке слева и у знака «+» на схеме. Ищет и по другим словам, которыми шаг называют: «если», «пауза», «api».
import { useEffect, useState } from 'react';
import type { ProcessItem } from '@crm/shared/builder';
import { tr } from '@crm/shared/i18n';
import { searchWords } from '../../../app/lang';
import { bestKind, findKinds, fitsStep, type KindInfo, type kindGroups } from '../model/catalog';

type Groups = ReturnType<typeof kindGroups>;
export function useStepFind(groups: Groups, blocks: ProcessItem[], pick: (found: { kind: KindInfo } | { block: ProcessItem }) => void, focus = false) {
  const [text, setText] = useState('');
  useEffect(searchWords, []);
  const found = findKinds(groups, text);
  const own = blocks.filter((b) => fitsStep(`${b.name} ${b.about}`, text));
  const best = text.trim() ? bestKind(found, text) : undefined;
  const field = (
    <input type="search" className="input step-find" placeholder={tr('Найти шаг')} aria-label={tr('Найти шаг')} value={text} autoFocus={focus} onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !text.trim()) return;
        e.preventDefault();
        if (best) pick({ kind: best });
        else if (own[0]) pick({ block: own[0] });
        else return;
        setText('');
      }} />
  );
  return { field, groups: found, blocks: own, /** Что поставит Enter. */ best: best?.kind, none: !found.length && !own.length && <p className="hint step-none">{tr('Такого шага нет. Попробуйте другое слово')}</p> };
}
