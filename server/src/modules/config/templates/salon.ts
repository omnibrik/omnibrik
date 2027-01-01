// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Салон красоты, маникюр, барбершоп. Базы, роли и процессы записи общие, своего здесь слова, права и страницы: мастер видит только своих клиентов, телефоны и деньги видят не все.
import type { FieldDef } from '@crm/shared/fields';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { visitClient, visitRecipes, type VisitOptions } from '../recipes/visits.ts';
import {
  categories, client, clientBase, clients, INBOX, kinds, nameOnly, paymentBase, payments, REPORTS, roles, seen, service, serviceBase, services, visit, visitBase, visits, visitTime,
} from './common.ts';
import { BOSS, day, earned, except, income, jobs, missed, month, owe, start, tasks } from './front.ts';
import { CORE, keep, lead, look, own, run, views, work, type Builtin } from './kit.ts';

const guests = clients(client.health, client.from, ...visitClient);
const list = services(service.open, service.who, service.share, service.again);
const book = visits(
  visitTime({ by: 'vi_master', roles: ['roles.master'], serviceWho: ['sv_who'], step: 15, hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '10:00', to: '20:00' }] }),
  visit.sum, visit.earned, visit.done, visit.files,
);
const money = payments();
const bases: Record<string, FieldDef[]> = { clients: guests, price_list: list, visits: book, payments: money };
const visiting: VisitOptions = {
  sum: true, every: true, lost: true, from: true, rule: 'Если не смогу прийти, предупрежу не позже чем за сутки', recall: 'Здравствуйте! Прошло время с вашего визита, и пора повторить. Ответьте на это сообщение, и мы подберём удобное время.',
};
const flows = () => ({
  ...tuned(visitRecipes(visiting), bases, 'visit_link', 'visit_desk', 'visit_remind', 'visit_close', 'visit_cancel', 'visit_again', 'visit_share'),
  ...tuned(moneyRecipes({ asks: 'desk' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

export const salon: Builtin = {
  id: 'salon', icon: 'scissors', name: 'Салон красоты, маникюр, барбершоп',
  about: 'Клиенты записываются сами по ссылке: выбирают услугу, мастера и свободное время. Система напоминает о визите, считает процент мастеру и подсказывает, кого пора позвать снова.',
  group: 'beauty', words: 'ногти нейл стрижка парикмахер барбер борода брови ресницы шугаринг депиляция визажист стилист косметология татуаж солярий студия красоты запись клиентов онлайн-запись',
  fits: ['Маникюр и педикюр', 'Парикмахерская', 'Барбершоп', 'Брови и ресницы', 'Эпиляция', 'Массаж и СПА', 'Кабинет косметолога', 'Тату и перманентный макияж'],
  lacks: 'Кассы здесь нет: чеки печатает ваша программа, а возврат денег вы проводите в «Финансах» сами. Абонементов и курсов на несколько сеансов нет. Часы записи одни на всех, а свой график каждому мастеру включают в поле «Время». Налоги своей страны вы вписываете сами.',
  later: ['telegram', 'site', 'mail'], visits: { who: 'master', whose: 'К мастеру', options: visiting, bases },
  examples: {
    price_list: [
      { sv_name: 'Женская стрижка', sv_minutes: 60, sv_open: true, sv_again: 45 }, { sv_name: 'Мужская стрижка', sv_minutes: 45, sv_open: true, sv_again: 28 }, { sv_name: 'Стрижка и борода', sv_minutes: 75, sv_open: true, sv_again: 28 },
      { sv_name: 'Окрашивание', sv_minutes: 150, sv_open: true, sv_again: 42 }, { sv_name: 'Маникюр с покрытием', sv_minutes: 90, sv_open: true, sv_again: 25 }, { sv_name: 'Педикюр', sv_minutes: 90, sv_open: true, sv_again: 35 },
      { sv_name: 'Коррекция бровей', sv_minutes: 30, sv_open: true, sv_again: 28 }, { sv_name: 'Чистка лица', sv_minutes: 60, sv_open: true, sv_again: 30 },
    ],
  },
  parts() {
    const v = views({
      reports: seen(['owner'], 'masters', 'paid', 'debts', 'visits', 'services', 'from'),
      sections: [
        { name: 'Сегодня в салоне', icon: 'calendar', roles: ['desk', 'owner'], blocks: [tasks, start('Записать клиента', 'visit_desk'), day('Кто сегодня придёт'), owe] },
        { name: 'Мои клиенты', icon: 'scissors', roles: ['master'], blocks: [day('Кто ко мне придёт'), start('Записать клиента', 'visit_desk'), tasks, month('mine', 'Принято за месяц'), earned] },
        {
          name: 'Дела салона', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            text('begin', '# С чего начать\n- **Мастера.** Добавьте их на странице «Сотрудники» с ролью «Мастер»: пока их нет, записаться не к кому. Принимаете сами? Дайте эту роль и себе.\n- **Услуги.** Впишите цены и укажите, кто что делает: клиенту предложат только этих мастеров.\n- **Процент мастеру.** Впишите его у услуги в поле «Исполнителю, %»: он начислится сам, когда отмечено, что клиент пришёл. Пусто: ничего не начисляется.\n- **Часы.** Записаться можно каждый день с 10:00 до 20:00. Поменять: база «Записи», поле «Время».\n- **Ссылка для клиентов.** Откройте процесс «Запись по ссылке», шаг «Старт», и поставьте ссылку в профиль соцсети и на карты.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks,
            income, month('came', 'Визитов за месяц'), missed,
            show('masters', 'half', 'Кто сколько принял', REPORTS.masters.config), show('debts', 'half', 'Кто должен', REPORTS.debts.config), jobs(),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('visits', 'payments'), roles: roles('desk', 'master', 'owner'), inbox: INBOX, processes: flows(),
      bases: {
        ...CORE.bases, clients: clientBase(guests, 'Кто к вам ходит, на что аллергия и когда был последний раз'), price_list: serviceBase(list, 'Что делаете, сколько это длится и стоит и кто из мастеров это умеет'),
        visits: visitBase(book, 'Кто, когда, на что и к какому мастеру записан'), payments: paymentBase(money),
      },
      rights: {
        desk: { ...v.rights('desk'), inbox: 'all', bases: { clients: work, price_list: { ...look, hidden: ['sv_share'] }, visits: { ...work, hidden: ['vi_earned'], readonly: ['vi_closed'] }, payments: { ...work, readonly: ['pm_booked'] } }, kinds: { visits: run('all'), payments: { ...run('all'), start: false } } },
        // Телефонов мастер не видит: с ними клиенты уходят вместе с ним. Аллергии видит и дописывает.
        master: {
          ...v.rights('master'), caps: ['personal'],
          bases: { clients: { ...nameOnly, edit: 'all', readonly: except(guests, 'cl_health', 'cl_phone', 'cl_email') }, price_list: look, visits: { ...own, create: false, readonly: except(book, 'vi_status', 'vi_done', 'vi_files', 'vi_note') } }, kinds: { visits: run('own') },
        },
        owner: {
          ...v.rights('owner'), inbox: 'all', caps: BOSS,
          bases: { clients: keep, price_list: keep, visits: keep, payments: keep, staff: work }, kinds: { visits: lead, payments: lead },
        },
      },
    };
  },
};
