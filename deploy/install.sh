#!/usr/bin/env bash
# Ставит CRM на чистую Ubuntu 24.04. Файл выпуска скачивают заранее:
#   tar -xf crm-1.0.0.tar install.sh
#   sudo bash install.sh crm-1.0.0.tar           по-русски на любом сервере: sudo CRM_LANG=ru bash install.sh …
# Второй запуск ничего не портит: он доделает то, чего не хватает. Паролей и адресов здесь нет, их сервер придумает или спросит сам.
# Обновляют не этим сценарием, а командой crm update или кнопкой в «Настройках».
set -Eeuo pipefail
umask 022
# Язык сервера: CRM_LANG важнее, потом LC_ALL и LANG. Этим же языком заговорят команда crm и новая система.
case "${CRM_LANG:-${LC_ALL:-${LANG:-}}}" in ru*) SPEECH=ru ;; *) SPEECH=en ;; esac
export LC_ALL=C DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a

# Открытый ключ выпусков и номер версии вписывает команда выпуска.
readonly KEY='@KEY@' VERSION='@VERSION@'
readonly OPT=/opt/crm PG=/etc/postgresql/18/main

# Каждый текст написан дважды: по-русски и по-английски.
say() { printf '\n— %s\n' "$([ "$SPEECH" = ru ] && echo "$1" || echo "$2")"; }
stop() { printf '\n%s\n' "$([ "$SPEECH" = ru ] && echo "Не вышло: $1" || echo "Stopped: $2")" >&2; exit 1; }
trap 'stop "команда на строке $LINENO закончилась ошибкой. Исправьте причину и запустите установку ещё раз" "the command on line $LINENO failed. Fix the cause and run the installer again"' ERR
TEMP=$(mktemp -d)
trap 'rm -rf -- "$TEMP"' EXIT

# ——— Подходит ли сервер ———

[ "$(id -u)" = 0 ] || stop 'нужны права администратора: sudo bash install.sh файл' 'administrator rights are needed: sudo bash install.sh <file>'
FILE=${1:-}
[ -f "$FILE" ] || stop 'назовите файл выпуска: sudo bash install.sh crm-1.0.0.tar' 'name the release file: sudo bash install.sh crm-1.0.0.tar'
FILE=$(realpath -- "$FILE")
# Файл читается, а не выполняется: в нём есть своя VERSION, и она спорила бы с нашей.
os() { sed -nE "s/^$1=\"?([^\"]*)\"?$/\1/p" /etc/os-release; }
[ "$(os ID)" = ubuntu ] && [ "$(os VERSION_ID)" = 24.04 ] || stop "нужна Ubuntu 24.04, а здесь $(os PRETTY_NAME)" "Ubuntu 24.04 is needed, this is $(os PRETTY_NAME)"
[ "$(uname -m)" = x86_64 ] || stop 'нужен процессор x86_64' 'an x86_64 processor is needed'
[ -d /run/systemd/system ] || stop 'нужен systemd: в контейнере эта установка не работает, для Docker есть compose.yml' 'systemd is needed: this installer does not work in a container, use compose.yml for Docker'
[ "$(awk '/^MemTotal/ {print int($2 / 1024)}' /proc/meminfo)" -ge 1800 ] || stop 'мало памяти: нужно хотя бы 2 ГБ' 'not enough memory: at least 2 GB is needed'
[ "$(df -Pm /var | awk 'NR == 2 {print $4}')" -ge 8000 ] || stop 'мало места: на диске с /var должно быть свободно хотя бы 8 ГБ' 'not enough space: the disk with /var needs at least 8 GB free'
# Через порты 80 и 443 люди открывают CRM. При втором запуске их держит сам Caddy, а чужую программу останавливает хозяин.
BUSY=$({ ss -ltnpH '( sport = :80 or sport = :443 )' 2>/dev/null || true; } | grep -v '"caddy"' | sed -E 's/^\S+ +\S+ +\S+ +(\S+) +\S+ *(users:\(\("([^"]+)".*)?$/\1 \3/' | sort -u | paste -sd, || true)
[ -z "$BUSY" ] || stop "порты 80 и 443 нужны CRM, а их уже держит другая программа: $BUSY. Остановите её или возьмите отдельный сервер" "the CRM needs ports 80 and 443, but another program already holds them: $BUSY. Stop it or use a separate server"

# ——— Файл выпуска: сначала подпись, потом всё остальное ———

say 'Проверяю подпись выпуска' 'Checking the release signature'
command -v openssl >/dev/null || { apt-get update -q; apt-get install -yq openssl; }
tar -xf "$FILE" -C "$TEMP" --no-same-owner release.json release.sig files.tar.gz || stop 'это не файл выпуска CRM, или он скачался не целиком' 'this is not a CRM release file, or it was not fully downloaded'
{ printf '\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00'; printf '%s' "$KEY" | base64 -d; } | base64 -w0 | { printf -- '-----BEGIN PUBLIC KEY-----\n'; cat; printf '\n-----END PUBLIC KEY-----\n'; } >"$TEMP/key.pem"
{ printf 'crm-release\n'; cat "$TEMP/release.json"; } >"$TEMP/signed"
base64 -d "$TEMP/release.sig" >"$TEMP/sig"
openssl pkeyutl -verify -pubin -inkey "$TEMP/key.pem" -rawin -in "$TEMP/signed" -sigfile "$TEMP/sig" >/dev/null 2>&1 || stop 'подпись не сходится. Этот файл выпустил кто-то другой или его изменили, ставить его нельзя' 'the signature does not match. Somebody else made this file or changed it, do not install it'
# Кавычки внутри текстов в JSON всегда с обратной чертой, поэтому найтись может только само свойство.
SUM=$(grep -oE '"payload":\{"size":[0-9]+,"sha256":"[0-9a-f]{64}"\}' "$TEMP/release.json" | grep -oE '[0-9a-f]{64}')
[ "$(sha256sum "$TEMP/files.tar.gz" | cut -d' ' -f1)" = "$SUM" ] || stop 'файл выпуска скачался с ошибкой. Скачайте его ещё раз' 'the release file is damaged. Download it again'
grep -qE "^\{\"format\":[0-9]+,\"product\":\"crm\",\"version\":\"${VERSION//./\\.}\"" "$TEMP/release.json" || stop 'сценарий и файл выпуска от разных версий. Достаньте install.sh из того же файла' 'the script and the release file are of different versions. Take install.sh from the same file'

# ——— Программы ———

say 'Ставлю PostgreSQL 18, Caddy и rsync' 'Installing PostgreSQL 18, Caddy and rsync'
apt-get update -q
# libatomic1 и libstdc++6 нужны Node, а в урезанных образах их нет.
apt-get install -yq ca-certificates curl gnupg rsync openssh-client ufw libatomic1 libstdc++6 postgresql-common
if [ ! -d "$PG" ]; then
  /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
  # База создаётся вместе с пакетом, поэтому её устройство задаётся заранее. Порядок букв каждая копия потом выберет сама, по своему языку.
  sed -i '/^#\?initdb_options/d' /etc/postgresql-common/createcluster.conf
  echo "initdb_options = '--encoding=UTF8 --locale=C --locale-provider=icu --icu-locale=und --data-checksums'" >>/etc/postgresql-common/createcluster.conf
  apt-get install -yq postgresql-18
fi
[ -d "$PG" ] || stop 'PostgreSQL 18 поставился, но его база не создалась. Посмотрите: pg_lsclusters' 'PostgreSQL 18 is installed, but its cluster was not created. See: pg_lsclusters'
# Программа обращается к базе по обычному порту. Занял его кто-то другой, и компании завелись бы в чужой базе.
[ "$(pg_lsclusters -h | awk '$1 == 18 && $2 == "main" {print $3}')" = 5432 ] || stop 'порт 5432 занят другой базой PostgreSQL. Поставьте CRM на отдельный сервер или освободите порт: pg_lsclusters' 'port 5432 is taken by another PostgreSQL cluster. Install the CRM on a separate server or free the port: pg_lsclusters'
if [ ! -f /etc/apt/sources.list.d/caddy-stable.list ]; then
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
  chmod 644 /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
fi
apt-get install -yq caddy

# ——— Программа CRM ———

say "Раскладываю CRM $VERSION" "Unpacking CRM $VERSION"
install -d -m 755 "$OPT" "$OPT/releases" "$OPT/sites"
install -d -m 755 /etc/crm
# Названный словами язык запоминается, иначе он каждый раз берётся у самого сервера.
[ -z "${CRM_LANG:-}" ] || echo "$SPEECH" >/etc/crm/lang
install -d -m 755 /var/lib/crm /etc/caddy/crm /etc/caddy/crm-closed
install -d -m 700 /var/backups/crm
if [ ! -d "$OPT/releases/$VERSION" ]; then
  NEW="$OPT/releases/$VERSION.new"
  rm -rf -- "$NEW"
  mkdir "$NEW"
  tar -xzf "$TEMP/files.tar.gz" -C "$NEW" --no-same-owner --no-same-permissions
  mkdir -p "$NEW/node_modules/@crm"
  ln -s ../../shared "$NEW/node_modules/@crm/shared"
  cp "$TEMP/release.json" "$TEMP/release.sig" "$NEW/"
  chown -R root:root "$NEW"
  mv "$NEW" "$OPT/releases/$VERSION"
fi
# Компаний ещё нет, значит прошлая установка остановилась на полпути: команда crm берётся из этого выпуска. Иначе её меняет обновление.
ls /etc/crm/*.json >/dev/null 2>&1 || rm -rf -- "$OPT/tool"
[ -e "$OPT/tool" ] || ln -s "releases/$VERSION" "$OPT/tool"
cat >/usr/local/bin/crm <<'CRM'
#!/bin/sh
# Команда crm. Программу с собой несёт сама CRM, поэтому Node на сервере ставить не нужно.
exec /opt/crm/tool/node/bin/node /opt/crm/tool/deploy/crm.ts "$@"
CRM
chmod 755 /usr/local/bin/crm
# Подпись сверяет и сама программа, своим ключом. Она же ставит службы systemd.
crm setup "$VERSION"

# ——— PostgreSQL: только местный сокет, без паролей ———

say 'Настраиваю PostgreSQL' 'Setting up PostgreSQL'
install -d -m 750 -o postgres -g postgres "$PG/pg_hba.crm.d"
# Одинарных кавычек этот файл не знает: PostgreSQL искал бы папку вместе с ними и не запустился. До 1.2.0 строка была с кавычками.
sed -i "s/^include_dir 'pg_hba.crm.d'/include_dir pg_hba.crm.d/" "$PG/pg_hba.conf"
# Первое подходящее правило решает всё, поэтому правила CRM стоят раньше остальных.
if ! grep -q '^include_dir pg_hba.crm.d' "$PG/pg_hba.conf"; then
  { printf '# Копии CRM: каждая видит только свои базы.\ninclude_dir pg_hba.crm.d\n\n'; cat "$PG/pg_hba.conf"; } >"$TEMP/hba"
  cat "$TEMP/hba" >"$PG/pg_hba.conf"
fi
HOW=reload-or-restart
if [ ! -f "$PG/conf.d/50-crm.conf" ]; then
  crm postgres >"$TEMP/pg.conf"
  install -m 644 "$TEMP/pg.conf" "$PG/conf.d/50-crm.conf"
  HOW=restart
fi
systemctl enable -q postgresql
if ! systemctl "$HOW" postgresql@18-main || ! systemctl is-active -q postgresql@18-main; then
  tail -n 15 /var/log/postgresql/postgresql-18-main.log >&2 || true
  stop 'PostgreSQL не запустился, причина строками выше' 'PostgreSQL did not start, the reason is in the lines above'
fi
in_base() { runuser -u postgres -- psql -Atc "$1" postgres; }
[ "$(in_base 'show server_encoding')" = UTF8 ] || stop 'в PostgreSQL выбрана не кодировка UTF8. Удалите пустую базу командой pg_dropcluster --stop 18 main и запустите установку ещё раз' 'the PostgreSQL encoding is not UTF8. Remove the empty cluster with pg_dropcluster --stop 18 main and run the installer again'
# Работающая база непонятную строку пропускает, а после перезагрузки сервера уже не запустится.
WRONG=$(in_base "select file_name || ', ' || line_number || ': ' || error from pg_hba_file_rules where error is not null")
[ -z "$WRONG" ] || stop "PostgreSQL не понимает строку в своих правилах входа. Исправьте её: $WRONG" "PostgreSQL does not understand a line in its access rules. Fix it: $WRONG"

# ——— Caddy: адрес, сертификат, страница «Обновляемся» ———

say 'Настраиваю Caddy' 'Setting up Caddy'
if ! grep -q '^import /etc/caddy/crm/\*\.caddy' /etc/caddy/Caddyfile; then
  # Страница-заглушка из пакета занимает порт 80. Свои правила, если они уже есть, остаются.
  if grep -q 'The Caddyfile is an easy way' /etc/caddy/Caddyfile; then : >/etc/caddy/Caddyfile; fi
  printf '\n# Копии CRM: файлы собирает команда crm.\nimport /etc/caddy/crm/*.caddy\n' >>/etc/caddy/Caddyfile
fi
systemctl enable -q caddy
systemctl restart caddy

# ——— Брандмауэр ———

say 'Настраиваю брандмауэр' 'Setting up the firewall'
# Порт SSH бывает не 22. Без него хозяин потерял бы сервер, поэтому сначала он, потом включение.
mkdir -p /run/sshd
PORTS=$( { sshd -T 2>/dev/null || true; } | awk '$1 == "port" {print $2}' | sort -u)
for port in ${PORTS:-22} ${SSH_CONNECTION:+"${SSH_CONNECTION##* }"}; do ufw allow "$port/tcp" >/dev/null; done
ufw allow 80/tcp >/dev/null
ufw allow 443 >/dev/null
ufw --force enable >/dev/null

if [ "$SPEECH" = ru ]; then cat <<DONE

Программа готова. Осталось завести компанию:

  1. Направьте домен на этот сервер: запись A с его адресом.
  2. sudo crm new main crm.example.com        ваш адрес вместо примера
  3. sudo crm check                           всё ли работает как надо
  4. sudo crm backup-to main /mnt/backup      второе место для копий: другой диск или сервер

Выбирайте адрес один раз: к нему привязаны ключи входа (Face ID, отпечаток) и подключения ИИ-агентов.
Все команды: sudo crm
DONE
else cat <<DONE

The program is ready. Now create the company:

  1. Point your domain to this server: an A record with its address.
  2. sudo crm new main crm.example.com        your address instead of the example
  3. sudo crm check                           is everything working as it should
  4. sudo crm backup-to main /mnt/backup      a second place for backups: another disk or server

Choose the address once: sign-in keys (Face ID, fingerprint) and AI agent connections are tied to it.
All commands: sudo crm
DONE
fi
