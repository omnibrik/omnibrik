// Значки, которые можно выбрать для базы, раздела, вида процесса и своего блока. Имя хранится в данных.
import {
  ArrowLeftRight, Award, BadgeCheck, Banknote, Bell, BookOpen, Bot, Box, Briefcase, Building2, Calculator, Calendar, Camera, Car, ChartColumn, CircleHelp, CircleX,
  ClipboardCheck, Clock, Code, Coins, CreditCard, Database, Eye, FileText, Flag, FolderOpen, Gamepad2, Gift, Globe, GraduationCap, Handshake, Headphones,
  Heart, House, IdCard, Image, Inbox, Key, Landmark, LayoutDashboard, Link as LinkIcon, ListChecks, Lock, Mail, MapPin, Megaphone, MessageCircle, Monitor,
  Package, PackageOpen, Percent, Phone, Plane, Receipt, Repeat, Rocket, RotateCcw, Scale, Scissors, Search, Send, Server, Settings, Shield, ShoppingCart, Smartphone, Star, Stethoscope, Store,
  Table2, Tag, Target, Truck, User, Users, Wallet, Workflow, Wrench, Zap, type LucideIcon,
} from 'lucide-react';
import { mark, tr } from '@crm/shared/i18n';

export const ICONS: Record<string, LucideIcon> = {
  'table-2': Table2, database: Database, 'layout-dashboard': LayoutDashboard, workflow: Workflow, 'list-checks': ListChecks, 'clipboard-check': ClipboardCheck,
  'badge-check': BadgeCheck, users: Users, user: User, 'id-card': IdCard, handshake: Handshake, briefcase: Briefcase, 'building-2': Building2, store: Store,
  'shopping-cart': ShoppingCart, package: Package, 'package-open': PackageOpen, box: Box, truck: Truck, tag: Tag, gift: Gift, key: Key,
  wallet: Wallet, banknote: Banknote, coins: Coins, 'credit-card': CreditCard, receipt: Receipt, landmark: Landmark, 'arrow-left-right': ArrowLeftRight,
  repeat: Repeat, inbox: Inbox, calculator: Calculator, scale: Scale, 'chart-column': ChartColumn, target: Target, globe: Globe, link: LinkIcon, server: Server, code: Code, bot: Bot, zap: Zap,
  monitor: Monitor, smartphone: Smartphone, 'gamepad-2': Gamepad2, phone: Phone, mail: Mail, 'message-circle': MessageCircle, send: Send, headphones: Headphones,
  megaphone: Megaphone, bell: Bell, calendar: Calendar, clock: Clock, 'file-text': FileText, 'folder-open': FolderOpen, 'book-open': BookOpen,
  'graduation-cap': GraduationCap, image: Image, camera: Camera, search: Search, eye: Eye, shield: Shield, lock: Lock, settings: Settings, wrench: Wrench,
  house: House, 'map-pin': MapPin, car: Car, plane: Plane, rocket: Rocket, star: Star, award: Award, heart: Heart, flag: Flag,
  scissors: Scissors, stethoscope: Stethoscope, percent: Percent, 'rotate-ccw': RotateCcw, 'circle-x': CircleX,
};
export const iconOf = (name: string): LucideIcon => ICONS[name] ?? CircleHelp;

/** Что нарисовано: так значок называет программа чтения с экрана. */
const DRAWN: Record<string, string> = {
  'table-2': mark('Таблица⟨значок⟩'), database: mark('База⟨значок⟩'), 'layout-dashboard': mark('Рабочий стол⟨значок⟩'), workflow: mark('Процесс⟨значок⟩'),
  'list-checks': mark('Список дел⟨значок⟩'), 'clipboard-check': mark('Планшет с галочкой⟨значок⟩'), 'badge-check': mark('Знак с галочкой⟨значок⟩'),
  users: mark('Люди⟨значок⟩'), user: mark('Человек⟨значок⟩'), 'id-card': mark('Удостоверение⟨значок⟩'), handshake: mark('Рукопожатие⟨значок⟩'),
  briefcase: mark('Портфель⟨значок⟩'), 'building-2': mark('Здание⟨значок⟩'), store: mark('Магазин⟨значок⟩'), 'shopping-cart': mark('Тележка⟨значок⟩'),
  package: mark('Посылка⟨значок⟩'), 'package-open': mark('Открытая коробка⟨значок⟩'), box: mark('Коробка⟨значок⟩'), truck: mark('Грузовик⟨значок⟩'),
  tag: mark('Ярлык⟨значок⟩'), gift: mark('Подарок⟨значок⟩'), key: mark('Ключ⟨значок⟩'), wallet: mark('Кошелёк⟨значок⟩'), banknote: mark('Купюра⟨значок⟩'),
  coins: mark('Монеты⟨значок⟩'), 'credit-card': mark('Банковская карта⟨значок⟩'), receipt: mark('Чек⟨значок⟩'), landmark: mark('Банк⟨значок⟩'),
  'arrow-left-right': mark('Стрелки в обе стороны⟨значок⟩'), repeat: mark('Повтор⟨значок⟩'), inbox: mark('Входящие⟨значок⟩'), calculator: mark('Калькулятор⟨значок⟩'),
  scale: mark('Весы⟨значок⟩'), 'chart-column': mark('График⟨значок⟩'), target: mark('Мишень⟨значок⟩'), globe: mark('Глобус⟨значок⟩'), link: mark('Ссылка⟨значок⟩'),
  server: mark('Сервер⟨значок⟩'), code: mark('Код⟨значок⟩'), bot: mark('Робот⟨значок⟩'), zap: mark('Молния⟨значок⟩'), monitor: mark('Монитор⟨значок⟩'),
  smartphone: mark('Смартфон⟨значок⟩'), 'gamepad-2': mark('Геймпад⟨значок⟩'), phone: mark('Телефонная трубка⟨значок⟩'), mail: mark('Письмо⟨значок⟩'),
  'message-circle': mark('Сообщение⟨значок⟩'), send: mark('Бумажный самолётик⟨значок⟩'), headphones: mark('Наушники⟨значок⟩'), megaphone: mark('Рупор⟨значок⟩'),
  bell: mark('Колокольчик⟨значок⟩'), calendar: mark('Календарь⟨значок⟩'), clock: mark('Часы⟨значок⟩'), 'file-text': mark('Документ⟨значок⟩'),
  'folder-open': mark('Папка⟨значок⟩'), 'book-open': mark('Книга⟨значок⟩'), 'graduation-cap': mark('Шапочка выпускника⟨значок⟩'), image: mark('Картинка⟨значок⟩'),
  camera: mark('Камера⟨значок⟩'), search: mark('Лупа⟨значок⟩'), eye: mark('Глаз⟨значок⟩'), shield: mark('Щит⟨значок⟩'), lock: mark('Замок⟨значок⟩'),
  settings: mark('Шестерёнка⟨значок⟩'), wrench: mark('Гаечный ключ⟨значок⟩'), house: mark('Дом⟨значок⟩'), 'map-pin': mark('Точка на карте⟨значок⟩'),
  car: mark('Машина⟨значок⟩'), plane: mark('Самолёт⟨значок⟩'), rocket: mark('Ракета⟨значок⟩'), star: mark('Звезда⟨значок⟩'), award: mark('Медаль⟨значок⟩'),
  heart: mark('Сердце⟨значок⟩'), flag: mark('Флаг⟨значок⟩'), scissors: mark('Ножницы⟨значок⟩'), stethoscope: mark('Стетоскоп⟨значок⟩'), percent: mark('Процент⟨значок⟩'), 'rotate-ccw': mark('Стрелка назад⟨значок⟩'), 'circle-x': mark('Крестик⟨значок⟩'),
};
export const iconName = (name: string): string => (DRAWN[name] ? tr(DRAWN[name]) : name);
