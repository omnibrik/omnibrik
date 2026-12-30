// Кабинет клиента, запись на время, форма и чат на сайте. Файлы миграций: 94x.
// Клиент и сотрудник не пересекаются: у кабинета свои адреса /api/portal/*, своя кука и свой сеанс (session.ts), а что клиент видит, решает sight.ts.
import type { FastifyInstance } from 'fastify';
import { everySecond } from '../../core/events.ts';
import clients from './clients.ts';
import './config-part.ts';
import './ops.ts';
import papers from './papers.ts';
import profile from './profile.ts';
import requests from './requests.ts';
import { portalGate } from './session.ts';
import settings from './settings.ts';
import signin from './signin.ts';
import site, { portalTick } from './site.ts';
import slots from './slots.ts';
import talk from './talk.ts';

export default async function portal(app: FastifyInstance) {
  everySecond(portalTick);
  await app.register(settings);
  await app.register(clients);
  await app.register(slots);
  await app.register(site);
  await app.register(async (own) => {
    own.decorateRequest('client', null);
    own.addHook('preHandler', portalGate(app.sql));
    await own.register(signin);
    await own.register(profile);
    await own.register(requests);
    await own.register(papers);
    await own.register(talk);
  });
}
