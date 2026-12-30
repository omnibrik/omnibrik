#!/usr/bin/env bash
# Проходит путь хозяина сервера от начала до конца: установка, компания, самопроверка, копия, второе место, восстановление, обновление, переезд.
# Меняет весь сервер, поэтому запускать только на чистой одноразовой Ubuntu 24.04. Второй файл это следующая версия с тем же ключом, как его собрать, видно в check.yml:
#   sudo bash .github/scripts/install.sh releases/crm-1.2.0.trial.tar releases/crm-1.2.1.trial.tar
set -Eeuo pipefail
FILE=$(realpath -- "$1")
NEXT=$(realpath -- "$2")
HERE=$(dirname -- "$(realpath -- "$0")")
HOST=crm.example.test
CA=/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt
step() { printf '\n=== %s\n' "$1"; }
# Проверка идёт на чужой машине: всё, что понадобится для разбора, она печатает сразу.
why() {
  journalctl -u 'crm*' -u caddy -u 'postgresql*' --no-pager -o cat -n 120
  tail -n 40 /var/log/postgresql/*.log
  systemctl --no-pager --failed
  ss -ltnup
}
trap 'why || true' ERR
cd "$(mktemp -d)"

# На части машин GitHub адрес 127.0.0.2:443 держит их собственная служба. Она остаётся на месте: установщик о ней не узнаёт, а Caddy ниже слушает только 127.0.0.1.
mkdir own
printf '#!/bin/sh\n/usr/bin/ss "$@" | grep -v "127.0.0.2:443"\n' >own/ss
chmod 755 own/ss
export PATH="$PWD/own:$PATH"

step 'Установка'
tar -xf "$FILE" install.sh
CRM_LANG=en bash install.sh "$FILE"
step 'Второй запуск ничего не портит'
CRM_LANG=en bash install.sh "$FILE" >/dev/null

# Настоящего домена здесь нет: сертификат выпускает сам Caddy, а адреса ведут на этот же сервер.
{ printf '{\n\tlocal_certs\n\tdefault_bind 127.0.0.1\n}\n'; cat /etc/caddy/Caddyfile; } >Caddyfile
cat Caddyfile >/etc/caddy/Caddyfile
echo "127.0.0.1 $HOST new.example.test" >>/etc/hosts
export NODE_EXTRA_CA_CERTS=$CA
answers() {
  for _ in $(seq 60); do curl -fsS --cacert "$CA" "https://$1/api/health" >/dev/null 2>&1 && return; sleep 1; done
  curl -v --cacert "$CA" "https://$1/api/health"
}

step 'Компания'
crm new main "$HOST" --seed full | tee new.txt
grep -q "https://$HOST" new.txt
answers "$HOST"
curl -fsS --cacert "$CA" "https://$HOST/" | grep -q '<div id="root"'
crm check
crm list

step 'Копия и второе место'
crm backup main
mkdir -p /mnt/second
crm backup-to main /mnt/second
ID=$(crm backups main | sed -n '1s/ .*//p')
test -s "/mnt/second/main/$ID/db.dump"
# Пропала местная папка: на втором месте копия остаётся.
mv /var/backups/crm/main /var/backups/crm/main.kept
install -d -m 700 /var/backups/crm/main
crm backup main
test -s "/mnt/second/main/$ID/db.dump"

step 'Восстановление со второго места'
rsync -a "/mnt/second/main/$ID" /var/backups/crm/main/
crm restore main "$ID" --yes
answers "$HOST"

step 'Служба сама делает копии и слушает просьбы'
systemctl is-active crm-tend@main.timer crm-tend@main.path
systemctl start crm-tend@main.service

# Дальше говорит server.mjs. Node берётся у самой CRM: другого на сервере хозяина нет.
/opt/crm/tool/node/bin/node "$HERE/server.mjs" walk "https://$HOST" main "$NEXT"
crm check

step 'Переезд одним файлом и удаление'
crm export main /root/main.tar.gz
crm new second new.example.test --from /root/main.tar.gz
answers new.example.test
crm remove second --now --yes
test ! -e /var/lib/crm/second
crm restart main
answers "$HOST"
crm check
echo 'Установка проходит от начала до конца'
