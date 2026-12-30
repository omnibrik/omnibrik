// Раздел «Мотивация». «Мой рост» открыт каждому, команда её руководителю, остальное по праву «Мотивация».
import { Route, Switch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { Empty } from '../../ui/kit';
import '../finance/finance.css';
import { useRights } from './data';
import { MinePage } from './Growth';
import './motivation.css';
import { part } from '../../ui/part';

const AccruedPage = part(() => import('./Accrued'), 'AccruedPage');
const LevelsPage = part(() => import('./Levels'), 'LevelsPage');
const PeoplePage = part(() => import('./People'), 'PeoplePage');
const PromotionsPage = part(() => import('./Promotions'), 'PromotionsPage');
const RuleEditor = part(() => import('./Rules'), 'RuleEditor');
const RulesPage = part(() => import('./Rules'), 'RulesPage');

export default function Page() {
  const { manage, leads } = useRights();
  return (
    <Switch>
      <Route path="/motivation"><MinePage /></Route>
      {leads && <Route path="/motivation/team"><PeoplePage key="team" scope="team" /></Route>}
      {manage && <Route path="/motivation/all"><PeoplePage key="all" scope="all" /></Route>}
      {manage && <Route path="/motivation/levels"><LevelsPage /></Route>}
      {manage && <Route path="/motivation/promotions"><PromotionsPage /></Route>}
      {manage && <Route path="/motivation/commissions"><RulesPage /></Route>}
      {manage && <Route path="/motivation/commissions/:id">{({ id }) => <RuleEditor key={id} id={id} />}</Route>}
      {manage && <Route path="/motivation/accrued"><AccruedPage /></Route>}
      <Route><Empty title={tr('Такой страницы нет')} text={tr('Возможно, ссылка неполная или у вашей роли нет к ней доступа.')} /></Route>
    </Switch>
  );
}
