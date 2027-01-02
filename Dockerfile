# syntax=docker/dockerfile:1
# Образ CRM: сервер, готовый интерфейс и служба обновлений и копий. База данных работает отдельно, см. compose.yml.

# ——— Сборка интерфейса ———
FROM node:26-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --workspace=web --workspace=shared --no-audit --no-fund
COPY shared shared
COPY web web
# Страницы справки (/help) собираются из этой папки.
COPY docs docs
RUN npm run build

# ——— Сервер ———
FROM node:26-slim
# Копии снимает pg_dump, а он нужен не старее самой базы. В Debian такого нет, поэтому берём его в хранилище PostgreSQL.
RUN set -eu; \
  keys=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc; \
  apt-get update; \
  apt-get install -y --no-install-recommends ca-certificates curl; \
  mkdir -p "$(dirname "$keys")"; \
  curl -fsSL --retry 3 -o "$keys" https://www.postgresql.org/media/keys/ACCC4CF8.asc; \
  echo "deb [signed-by=$keys] https://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo "$VERSION_CODENAME")-pgdg main" > /etc/apt/sources.list.d/pgdg.list; \
  apt-get update; \
  apt-get install -y --no-install-recommends postgresql-client-18; \
  apt-get purge -y --auto-remove curl; \
  rm -rf /var/lib/apt/lists/*
# Служба работает от root, а CRM от пользователя node: подменить программу или стереть копии она не может.
ENV NODE_ENV=production CRM_HOST=0.0.0.0 CRM_DATA=/data CRM_BOX_USER=node
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev --workspace=server --workspace=shared --no-audit --no-fund && npm cache clean --force
COPY shared/src shared/src
COPY server/src server/src
COPY server/migrations server/migrations
COPY server/fonts server/fonts
COPY deploy deploy
COPY LICENSE NOTICE.md CHANGELOG*.md ./
COPY --from=web /app/web/dist web/dist
# Файлы сотрудников, ключ шифрования, пароль первого входа и программы версий. Без этой папки секреты из базы не прочитать.
RUN mkdir /data && chown node:node /data
# Программы мостов (WhatsApp, Телеграм и Instagram с обычного номера или аккаунта) работают от своего пользователя: файлы компании, ключ и пароль базы им не видны. Сеть у них общая с CRM, поэтому с паролем базы из compose.yml служба мост не ставит. Самих программ в образе нет, их скачивают у авторов по просьбе администратора.
# По этой переменной служба узнаёт образ, который мосты умеет.
RUN useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin crmb
ENV CRM_BOX_BRIDGE_USER=crmb
VOLUME /data
EXPOSE 4000
# Идёт обновление: вместо CRM отвечает страница «Обновляемся», и это не поломка. Но пока CRM не ответила ни разу, контейнер не готов: first говорит об этом.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10m CMD ["node", "-e", "fetch('http://127.0.0.1:4000/api/health').then(async (r) => process.exit(r.ok || (await r.json()).first === false ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "deploy/box.ts"]
