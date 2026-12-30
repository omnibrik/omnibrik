// «Настройки → Модули»: что стоит, каталог, сохранить своё. Сам модуль открывается по /settings/modules/имя.
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { useCan } from '../../../app/session';
import { Segmented } from '../../../ui/kit';
import '../api/api.css';
import { Card } from './Card';
import { Catalog } from './Catalog';
import { List } from './List';
import { HOME } from './parts';
import './plugins.css';
import { Rules } from './Rules';
import { Save } from './Save';

const TABS = ['catalog', 'rules', 'save'];

export default function Modules() {
  const [path, go] = useLocation();
  const settings = useCan('settings');
  const rest = decodeURIComponent(path.slice(HOME.length + 1));
  // В имени модуля всегда есть точка, поэтому со словами адреса оно не спутается.
  if (rest.includes('.')) return <div className="api pm"><Card key={rest} id={rest} /></div>;
  const tab = TABS.includes(rest) ? rest : '';
  return (
    <div className="api pm">
      <Segmented label={tr('Модули')} value={tab ? `${HOME}/${tab}` : HOME} onChange={go} options={[{ value: HOME, label: tr('Установленные') }, { value: `${HOME}/catalog`, label: tr('Каталог') }, { value: `${HOME}/rules`, label: tr('Правила') }, ...(settings ? [{ value: `${HOME}/save`, label: tr('Сохранить своё') }] : [])]} />
      {tab === 'catalog' ? <Catalog /> : tab === 'rules' ? <Rules /> : tab === 'save' && settings ? <Save /> : <List adding={rest === 'new'} />}
    </div>
  );
}
