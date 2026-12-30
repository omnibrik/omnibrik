// Счета, статьи, операции, бюджет, закрытие месяца, курсы, зарплаты. Файлы миграций: 5xx.
import type { FastifyInstance } from 'fastify';
import { everySecond } from '../../core/events.ts';
import { registerFinanceActions } from './actions.ts';
import advances from './advances.ts';
import books from './books.ts';
import companies from './companies.ts';
import './config-part.ts';
import currencies from './currencies.ts';
import deductions from './deductions.ts';
import operations from './operations.ts';
import pairs from './pairs.ts';
import payTerms from './pay-terms.ts';
import payroll from './payroll-http.ts';
import { ratesTick } from './providers.ts';
import reports from './reports.ts';
import rateSources from './sources.ts';

export default async function finance(app: FastifyInstance) {
  registerFinanceActions();
  everySecond(ratesTick);
  for (const part of [currencies, pairs, rateSources, companies, books, operations, reports, payTerms, deductions, advances, payroll]) await app.register(part);
}
