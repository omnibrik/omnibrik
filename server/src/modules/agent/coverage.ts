// Решения по маршрутам, которые появились раньше карты полноты. Новые части записывают свои у себя.
import { mark } from '@crm/shared/i18n';
import { coverRoutes } from '../../core/coverage.ts';

const ACCESS = mark('Ключи API и подключения агентов создаёт, меняет и отзывает только человек: иначе агент сам выдал бы себе больше прав.');
const SELF = mark('Свой пароль, второй шаг, устройства и коды входа каждый человек меняет только сам.');
const ANSWER = mark('На просьбы агента отвечает человек: в этом их смысл.');
const SERVICE_LOGIN = mark('В чужой сервис входит человек своей учётной записью. Агент может подключить сервис и дать человеку ссылку на экран «Сервисы».');

const HOOK_SECRET = mark('Секрет подписи веб-хука показывается один раз тому, кто его выпускает.');
const SLIP = mark('Временный пароль сотрудника открывает на своём экране человек. Агенту его не показывают.');
// без перевода: объяснение для разработчика
const SCREEN = 'Личное удобство на экране: черновик, отметка о прочтении, избранное. На работу компании не влияет';
// без перевода: объяснение для разработчика
const TRY = 'Проба в конструкторе, ничего не сохраняет. Агент проверяет процесс целиком через simulate_process';
// без перевода: объяснение для разработчика
const OUTSIDE = 'Страница для человека снаружи: он открывает её по своей личной ссылке';

coverRoutes(
  // Базы и строки
  [{ part: 'bases' }, 'POST /bases', 'PATCH /bases/:id', 'DELETE /bases/:id', 'POST /bases/:id/fields', 'PUT /bases/:id/fields/order', 'PATCH /fields/:id', 'DELETE /fields/:id', 'POST /fields/:id/convert', 'POST /bases/:id/views', 'PATCH /views/:id', 'DELETE /views/:id'],
  [{ op: 'trash.restore' }, 'POST /bases/:id/restore', 'POST /fields/:id/restore', 'POST /processes/:id/restore', 'POST /reports/:id/restore', 'POST /sections/:id/restore', 'POST /calculators/:id/restore', 'POST /teams/:id/restore', 'POST /connections/:id/restore', 'POST /webhooks/:id/restore',
    'POST /finance/accounts/:id/restore', 'POST /finance/categories/:id/restore', 'POST /finance/projects/:id/restore', 'POST /finance/companies/:id/restore', 'POST /finance/deductions/:id/restore', 'POST /finance/pay-schemes/:id/restore', 'POST /finance/rate-sets/:id/restore', 'POST /finance/rate-sources/:id/restore',
    'POST /motivation/lines/:id/restore', 'POST /motivation/grades/:id/restore', 'POST /motivation/rules/:id/restore', 'POST /motivation/promotions/:id/restore'],
  [{ op: 'rows.create' }, 'POST /bases/:id/rows'], [{ op: ['rows.update', 'rows.remove', 'rows.restore'] }, 'POST /bases/:id/bulk'], [{ op: 'rows.find' }, 'POST /bases/:id/query', 'POST /bases/:id/ids', 'POST /bases/:id/totals', 'POST /bases/:id/export'],
  [{ op: 'rows.save' }, 'POST /bases/:id/import', 'POST /imports/:id/check', 'POST /imports/:id/run'], [{ op: 'rows.update' }, 'PATCH /rows/:id'], [{ op: 'rows.remove' }, 'DELETE /rows/:id'], [{ op: 'rows.erase' }, 'POST /rows/:id/erase'], [{ op: 'rows.restore' }, 'POST /rows/:id/restore'], [{ op: 'rows.reveal' }, 'POST /rows/:id/reveal'],
  [{ op: 'files.add' }, 'POST /files'], [{ op: 'messages.start' }, 'POST /rows/:id/contact'],
  // Процессы, заявки, задачи
  [{ tool: 'create_process' }, 'POST /processes'], [{ tool: 'update_process' }, 'PUT /processes/:id/draft'], [{ tool: 'publish_process' }, 'POST /processes/:id/publish'], [{ part: 'processes' }, 'PATCH /processes/:id', 'POST /processes/:id/archive', 'POST /motivation/process'], [{ part: 'kinds' }, 'POST /kinds', 'PATCH /kinds/:id'],
  [{ op: 'processes.file' }, 'POST /processes/:id/guide-files'], [{ op: 'processes.link' }, 'POST /processes/:id/link'], [{ op: 'processes.versions' }, 'POST /processes/:id/versions/:version/restore'], [{ op: 'requests.start' }, 'POST /processes/:id/start'], [{ op: 'requests.start.rows' }, 'POST /processes/:id/start-many'],
  [{ none: TRY }, 'POST /processes/code-test', 'POST /processes/http-test', 'POST /connections/try', 'POST /ai/try', 'POST /ai/check', 'POST /calculators/try', 'POST /tasks/:id/calculate', 'POST /finance/rate-sources/test', 'POST /settings/signin/sms'],
  [{ op: 'requests.cancel' }, 'POST /requests/:id/cancel'], [{ op: 'requests.retry' }, 'POST /requests/:id/retry'], [{ op: 'requests.reveal' }, 'POST /requests/:id/reveal', 'POST /issued/:id/reveal'], [{ op: 'requests.stop.rows' }, 'POST /requests/:id/rows/stop'],
  [{ op: 'tasks.complete' }, 'POST /tasks/:id/complete'], [{ op: 'tasks.decide' }, 'POST /tasks/:id/decide', 'POST /tasks/decide'], [{ op: 'tasks.pass' }, 'POST /tasks/:id/reassign'], [{ op: 'tasks.resume' }, 'POST /tasks/:id/resume'], [{ op: 'tasks.stuck' }, 'POST /tasks/:id/stuck'], [{ op: 'tasks.take' }, 'POST /tasks/:id/take'],
  [{ op: 'tasks.row' }, 'PATCH /issued/:id', 'POST /issued/:id/done'], [{ op: 'issued.return' }, 'POST /issued/:id/return'], [{ op: 'tasks.learn' }, 'POST /learning/read'], [{ part: 'learning' }, 'PUT /learning/settings'],
  // Переписка и обсуждение
  [{ op: 'dialogs.change' }, 'POST /inbox/:id/take', 'POST /inbox/:id/pass', 'POST /inbox/:id/close', 'POST /inbox/:id/reopen'], [{ op: 'dialogs.link' }, 'POST /inbox/:id/row', 'DELETE /inbox/:id/row'], [{ op: 'dialogs.merge' }, 'POST /inbox/:id/merge'], [{ op: 'dialogs.split' }, 'POST /inbox/:id/split'],
  [{ op: 'dialogs.request' }, 'POST /inbox/:id/requests'], [{ op: 'messages.send' }, 'POST /inbox/:id/messages', 'POST /inbox/request/:id'], [{ op: 'messages.retry' }, 'POST /inbox/messages/:id/retry'],
  [{ part: 'replies' }, 'POST /inbox/replies', 'PATCH /inbox/replies/:id', 'PUT /inbox/replies/order'], [{ none: 'Подставляет значения в быстрый ответ на экране. Агент читает заготовки в настройке и пишет текст сам' }, 'POST /inbox/replies/:id/fill'], [{ part: 'inbox' }, 'PUT /inbox/settings'],
  [{ op: 'comments.add' }, 'POST /rows/:id/comments', 'POST /talk/rows/:id', 'POST /talk/requests/:id'], [{ op: 'comments.change' }, 'PATCH /talk/messages/:id', 'DELETE /talk/messages/:id', 'POST /talk/messages/:id/restore', 'DELETE /comments/:id'],
  [{ none: SCREEN }, 'PUT /talk/messages/:id/reactions', 'PUT /talk/rows/:id/follow', 'POST /talk/rows/:id/seen', 'PUT /talk/requests/:id/follow', 'POST /talk/requests/:id/seen', 'PUT /drafts', 'DELETE /drafts', 'PUT /learning/fold', 'PUT /learning/me', 'POST /notifications/read', 'PUT /me/lang', 'PUT /me/look', 'PUT /finance/pairs', 'POST /data/menu', 'PUT /config/setup'],
  // Люди и права
  [{ op: 'people.create' }, 'POST /users'], [{ op: 'people.update' }, 'PATCH /users/:id', 'POST /users/:id/card'], [{ op: 'people.away' }, 'PUT /users/:id/away'], [{ op: 'people.access' }, 'POST /users/:id/block', 'POST /users/:id/dismiss', 'POST /users/:id/return'], [{ op: 'people.reset' }, 'POST /users/:id/password', 'POST /users/:id/signin/reset'],
  [{ part: 'teams' }, 'POST /teams', 'PATCH /teams/:id', 'POST /teams/:id/archive'], [{ part: 'roles' }, 'POST /roles', 'PATCH /roles/:id', 'POST /roles/:id/delete', 'PUT /roles/order'], [{ part: 'rights' }, 'PUT /grants'], [{ part: 'signin' }, 'PUT /settings/signin'],
  [{ human: SLIP }, 'POST /password-slips/:id/open'],
  [{ human: SELF }, 'POST /me/password', 'POST /login', 'POST /logout', 'POST /signin/backup', 'POST /signin/cancel', 'POST /signin/contacts', 'DELETE /signin/contacts/:kind', 'POST /signin/contacts/confirm', 'POST /signin/devices/drop', 'POST /signin/devices/others', 'POST /signin/key', 'POST /signin/key/ask', 'POST /signin/prove',
    'POST /signin/recover', 'POST /signin/recover/check', 'POST /signin/recover/password', 'POST /signin/second', 'POST /signin/second/key', 'POST /signin/second/send', 'PATCH /signin/ways/:id', 'DELETE /signin/ways/:id', 'POST /signin/ways/app', 'POST /signin/ways/app/:id', 'POST /signin/ways/code', 'POST /signin/ways/key', 'POST /signin/ways/key/ask'],
  [{ human: ACCESS }, 'POST /keys', 'PATCH /keys/:id', 'POST /keys/:id/revoke', 'POST /keys/:id/try', 'POST /keys/agents', 'POST /oauth/allow', 'POST /oauth/deny'], [{ human: ANSWER }, 'POST /agents/asks/:id/accept', 'POST /agents/asks/:id/decline'],
  [{ op: 'guard.raise' }, 'POST /guard/limits/:id/raise'], [{ op: 'guard.seen' }, 'POST /guard/alerts/:id/seen'],
  // Деньги, зарплата, мотивация
  [{ part: 'accounts' }, 'POST /finance/accounts', 'PATCH /finance/accounts/:id', 'POST /finance/accounts/:id/archive'], [{ part: 'categories' }, 'POST /finance/categories', 'PATCH /finance/categories/:id', 'POST /finance/categories/:id/archive'], [{ part: 'projects' }, 'POST /finance/projects', 'PATCH /finance/projects/:id', 'POST /finance/projects/:id/archive'],
  [{ part: 'companies' }, 'POST /finance/companies', 'PATCH /finance/companies/:id', 'POST /finance/companies/:id/archive'], [{ part: 'companyFields' }, 'PUT /finance/company-fields'], [{ part: 'currencies' }, 'POST /finance/currencies', 'PATCH /finance/currencies/:code', 'POST /finance/currencies/:code/archive', 'POST /finance/currencies/:code/restore'],
  [{ part: 'money' }, 'PUT /finance/main'], [{ part: 'rateSets' }, 'POST /finance/rate-sets', 'PATCH /finance/rate-sets/:id', 'POST /finance/rate-sets/:id/archive'], [{ part: 'rateSources' }, 'POST /finance/rate-sources', 'PATCH /finance/rate-sources/:id', 'POST /finance/rate-sources/:id/archive'], [{ part: 'rateRules' }, 'PUT /finance/rate-rules'],
  [{ part: 'deductions' }, 'POST /finance/deductions', 'PATCH /finance/deductions/:id', 'POST /finance/deductions/:id/archive', 'PUT /finance/deductions/order'], [{ part: 'paySchemes' }, 'POST /finance/pay-schemes', 'PATCH /finance/pay-schemes/:id', 'POST /finance/pay-schemes/:id/archive'], [{ part: 'payroll' }, 'PUT /finance/payroll-settings'],
  [{ op: 'rates.set' }, 'PUT /finance/rates', 'POST /finance/rates/reset'], [{ op: 'rates.update' }, 'POST /finance/rates/doubt', 'POST /finance/rate-sets/:id/update', 'POST /finance/operations/fill'], [{ op: 'rates.get' }, 'POST /finance/convert'],
  [{ op: 'money.add' }, 'POST /finance/operations'], [{ op: 'money.cancel' }, 'POST /finance/operations/:id/cancel'], [{ op: 'money.plan' }, 'PUT /finance/budget', 'POST /finance/budget/copy'], [{ op: 'money.month' }, 'POST /finance/months/:month/close', 'POST /finance/months/:month/open'],
  [{ op: 'payroll.build' }, 'POST /finance/payrolls', 'POST /finance/payrolls/:id/rebuild'], [{ op: 'payroll.move' }, 'POST /finance/payrolls/:id/review', 'POST /finance/payrolls/:id/back', 'POST /finance/payrolls/:id/approve', 'POST /finance/payrolls/:id/pay'],
  [{ op: 'payroll.accrue' }, 'POST /finance/accruals'], [{ op: 'payroll.drop' }, 'DELETE /finance/accruals/:id'], [{ op: 'payroll.person' }, 'POST /finance/pay-terms', 'DELETE /finance/pay-terms/:id', 'POST /finance/pay-companies', 'PUT /finance/payrolls/:id/people/:userId', 'POST /finance/advances/:id/close'],
  [{ part: 'gradeLines' }, 'POST /motivation/lines', 'PATCH /motivation/lines/:id', 'POST /motivation/lines/:id/archive'], [{ part: 'grades' }, 'POST /motivation/grades', 'PATCH /motivation/grades/:id', 'POST /motivation/grades/:id/archive', 'PUT /motivation/grades/order'],
  [{ part: 'commissionRules' }, 'POST /motivation/rules', 'PATCH /motivation/rules/:id', 'POST /motivation/rules/:id/archive', 'POST /motivation/rules/:id/on', 'POST /motivation/rules/:id/off', 'PUT /motivation/rules/order'], [{ part: 'promotionRules' }, 'POST /motivation/promotions', 'PATCH /motivation/promotions/:id', 'POST /motivation/promotions/:id/archive', 'POST /motivation/promotions/:id/on', 'POST /motivation/promotions/:id/off'],
  [{ op: 'motivation.check' }, 'POST /motivation/check'], [{ op: 'motivation.fill' }, 'POST /motivation/lines/:id/fill'], [{ op: 'motivation.grade' }, 'POST /motivation/users/:id/grade'], [{ op: 'motivation.commission' }, 'POST /motivation/commissions/:id/retry', 'POST /motivation/commissions/:id/reverse'],
  // Отчёты, разделы, меню, калькуляторы
  [{ part: 'reports' }, 'POST /reports', 'PATCH /reports/:id', 'DELETE /reports/:id', 'PUT /reports/:id/schedule'], [{ part: 'sections' }, 'POST /sections', 'PATCH /sections/:id', 'DELETE /sections/:id', 'PUT /sections/order'], [{ part: 'menu' }, 'PUT /menu', 'DELETE /menu', 'POST /menu/add'],
  [{ part: 'calculators' }, 'POST /calculators', 'PATCH /calculators/:id', 'POST /calculators/:id/archive', 'PUT /calculators/order'], [{ op: 'calculators.run' }, 'POST /calculators/:id/run'],
  [{ op: 'reports.run' }, 'POST /data/reports/:id/run', 'POST /data/reports/:id/rows', 'POST /data/reports/:id/export', 'POST /data/reports/run', 'POST /data/reports/rows', 'POST /data/home/:metric/rows', 'POST /data/sections/:id/:block/run', 'POST /data/sections/:id/:block/rows', 'POST /data/sections/:id/:block/export'],
  // Система
  [{ part: 'workdays' }, 'PUT /settings'], [{ op: 'brand.logo' }, 'PUT /brand'], [{ op: 'secrets.save' }, 'POST /secrets'], [{ op: 'secrets.remove' }, 'POST /secrets/delete'],
  [{ tool: 'apply_config' }, 'POST /config/apply'], [{ tool: 'plan_config' }, 'POST /config/plan'], [{ tool: 'get_config' }, 'POST /config/export'], [{ op: 'templates.save' }, 'POST /config/templates'], [{ op: 'templates.remove' }, 'DELETE /config/templates/:id'], [{ op: 'catalog.card' }, 'POST /catalog/:id/plan'], [{ op: 'catalog.create' }, 'POST /catalog/:id/create'],
  [{ part: 'connections' }, 'POST /connections', 'PATCH /connections/:id', 'DELETE /connections/:id', 'PUT /connections/:id/tools'], [{ op: 'services.check' }, 'POST /connections/:id/check'], [{ op: 'services.permit' }, 'POST /connections/permits'], [{ human: SERVICE_LOGIN }, 'POST /connections/:id/login', 'POST /connections/back'],
  [{ part: 'ai' }, 'PUT /ai', 'PUT /ai/enabled'], [{ part: 'webhooks' }, 'POST /webhooks', 'PATCH /webhooks/:id', 'DELETE /webhooks/:id'], [{ op: 'hooks.retry' }, 'POST /webhooks/:id/test', 'POST /webhooks/:id/retry', 'POST /webhooks/deliveries/:id/retry'], [{ human: HOOK_SECRET }, 'POST /webhooks/:id/secret'],
  // Не для агента
  [{ none: 'Это и есть вход для программ: те же операции' }, 'POST /v1/:operation', 'PUT /v1/:operation', 'PATCH /v1/:operation', 'DELETE /v1/:operation', 'POST /v1/files'], [{ none: 'Программа агента сама получает и сдаёт свой ключ' }, 'POST /oauth/register', 'POST /oauth/token', 'POST /oauth/revoke'],
  [{ none: OUTSIDE }, 'POST /start/:token', 'POST /start/:token/files', 'POST /start/:token/pick', 'POST /x/:token/pick', 'POST /x/:token', 'POST /x/:token/files', 'POST /x/:token/reveal', 'POST /answer/:token', 'POST /hook/:token'],
);
