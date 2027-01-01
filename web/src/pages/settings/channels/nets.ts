// Слова, которые у каждого мессенджера свои: как называется аккаунт, куда нажимать в телефоне, почему вход не вышел. Шаги и кнопки у всех общие.
// Новая сеть: её слова здесь, а предупреждение и поля подключения в shared/src/messengers.ts.
import { tr } from '@crm/shared/i18n';
import { numberFields, numberRules, type LoginStep, type NumberView } from '@crm/shared/messengers';
import { netOf, type BridgeNet } from '@crm/shared/upgrade/bridges';

interface Hint {
  title: string;
  text?: string;
}
export interface NetWords {
  /** Куда нажать в телефоне, чтобы снять код, и где потом проверить, что CRM вышла. */
  scan: Hint[];
  devices: Hint;
  /** Код открыли на телефоне: снять его самому с себя нечем. */
  otherScreen: string;
  asks: string;
  /** Кого не брать с первой минуты: подсказка в поле и под ним. */
  skipLine: string;
  skipHint: string;
  /** Вход удался: что ещё нужно знать. */
  done: (who: string) => string;
  after: string[];
  /** Вход не удался. Пусто: такого шага у этой сети не бывает. */
  fails: Partial<Record<LoginStep, { title: string; text: string }>>;
  /** Карточка: программу перестали принимать, отключить, отключили. */
  outdated: string;
  offText: string;
  leftTitle: (name: string) => string;
  /** «Личное»: под полем для номера. */
  personalHint: string;
}
const WORDS: Partial<Record<BridgeNet, () => NetWords>> = {
  wa: () => ({
    scan: [
      { title: tr('Откройте WhatsApp на телефоне с этим номером') },
      { title: tr('Найдите «Связанные устройства»'), text: tr('На Android они под тремя точками вверху, на iPhone в «Настройках».') },
      { title: tr('Нажмите «Привязка устройства» и наведите камеру на код') },
    ],
    devices: { title: tr('Откройте «Связанные устройства»'), text: tr('Они в WhatsApp на телефоне с этим номером: на Android под тремя точками, на iPhone в «Настройках».') },
    otherScreen: tr('Код снимают камерой телефона, на котором стоит WhatsApp. Поэтому откройте эту страницу на другом экране, например на компьютере.'),
    asks: tr('Просим код у WhatsApp…'),
    skipLine: tr('По номеру в строке'),
    skipHint: tr('Номера семьи и друзей, если они пишут сюда. WhatsApp не всегда называет номер собеседника: тогда чат появится, и его можно убрать кнопкой в самом диалоге.'),
    done: (who) => (who ? tr('Номер {phone} подключён', { phone: who }) : tr('Номер подключён')),
    after: [
      tr('Попросите кого-нибудь написать на него: диалог появится во «Входящих».'),
      tr('Через несколько минут CRM получит контакты телефона. Кого из них не брать, отметьте кнопкой «Личное» у номера.'),
      tr('Телефон не выключайте надолго: без сети дольше двух недель WhatsApp отключит CRM.'),
    ],
    fails: {
      expired: { title: tr('Коды закончились'), text: tr('Так бывает, если не успеть. Возьмите телефон в руки и покажите новый код.') },
      passkey: { title: tr('Этот номер так не подключить'), text: tr('WhatsApp просит для него ключ доступа, а передать его отсюда нельзя. Подключите другой номер или этот же официально, через Meta.') },
      other: { title: tr('Это другой номер'), text: tr('В этом подключении раньше был другой номер, и переписки смешались бы. Войдите с прежнего номера, а этот подключите отдельно.') },
      failed: { title: tr('Подключить не получилось'), text: tr('Подождите минуту и покажите код ещё раз.') },
    },
    outdated: tr('Программа моста устарела, и WhatsApp её больше не принимает. Проверенной новой версии пока нет. Как только она появится, придёт уведомление, а до тех пор отвечайте с телефона'),
    offText: tr('CRM выйдет из этого номера: сообщения перестанут приходить и уходить. Переписка останется, на телефоне всё будет работать как раньше. После этого проверьте в телефоне «Связанные устройства».'),
    leftTitle: (name) => tr('{name}: номер отключён, проверьте телефон', { name }),
    personalHint: tr('WhatsApp не всегда называет номер собеседника. Тогда чат появится, и его можно убрать кнопкой в самом диалоге.'),
  }),
};
export const netWords = (channel: string): NetWords => (WORDS[netOf(channel) ?? 'wa'] ?? WORDS.wa!)();

/** Правила подключения: только те, о которых у этой сети спрашивают. Чего не выбирали, то обычное. */
export const rulesOf = (channel: string, data: Record<string, string> = {}): Record<string, string> => { const [net, all] = [netOf(channel), numberRules(data)]; return net ? Object.fromEntries(numberFields(net).map((id) => [id, all[id]])) : {}; };
/** Как назвать сам аккаунт: @имя, телефон, имя, что есть. Пусто: в него ещё не входили. */
export const accountName = (n: NumberView): string => (n.nick ? `@${n.nick}` : n.phone || n.name || '');
