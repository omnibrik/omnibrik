// Места для других частей системы. Раздел добавляет сюда свой компонент: он сам читает данные и ничего не рисует, если показать нечего.
import type { ComponentType } from 'react';
import { PhoneCalendarBlock } from '../bases/Phone';
import { MailNotices } from '../settings/mail/Notices';
import { ShiftsBlock } from '../shifts/Mine';
import { TelegramMine } from '../settings/telegram/Mine';

/** Над списком уведомлений: привязка Телеграма и других способов получать их вне системы. */
export const NOTICE_BLOCKS: ComponentType[] = [TelegramMine, MailNotices];
/** В «Моей работе» под сменой: свой график смен. */
export const WORK_BLOCKS: ComponentType[] = [ShiftsBlock, PhoneCalendarBlock];
