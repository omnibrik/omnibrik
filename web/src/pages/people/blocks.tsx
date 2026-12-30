// Блоки других разделов на карточке сотрудника: уровень и комиссии, привязка Телеграма.
// Раздел добавляет сюда свой компонент. Он сам читает данные и ничего не рисует, если показать нечего.
import type { ComponentType } from 'react';
import { TimeBlock } from '../me/TimeBlock';
import { LevelBlock } from '../motivation/LevelBlock';
import { UserSigninBlock } from '../settings/signin/UserBlock';
import { TelegramUserBlock } from '../settings/telegram/Mine';

export const CARD_BLOCKS: ComponentType<{ userId: string }>[] = [LevelBlock, TimeBlock, UserSigninBlock, TelegramUserBlock];
