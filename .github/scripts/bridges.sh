#!/usr/bin/env bash
# Ставит пробный выпуск CRM на одноразовую машину, а дальше говорит bridges.mjs: настоящая программа моста, отделена ли она от CRM, вход так далеко, как можно без аккаунта, обновление, возврат, удаление.
# Меняет весь сервер, поэтому запускать только на чистой одноразовой Ubuntu 24.04:
#   sudo bash .github/scripts/bridges.sh releases/crm-1.5.0.trial.tar bridges.json wa 0.2612.0,0.2701.0
set -Eeuo pipefail
FILE=$(realpath -- "$1")
LIST=$(realpath -- "$2")
HERE=$(dirname -- "$(realpath -- "$0")")
HOST=crm.example.test
CA=/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt
# Журнал моста печатать можно: телефонов, имён и кодов присмотр в него не пускает.
why() {
  systemctl --no-pager status 'crm-bridge@*'
  journalctl -u 'crm*' -u caddy --no-pager -o cat -n 150
  cat /var/lib/crm/main/state/bridges.json
}
trap 'why || true' ERR
cd "$(mktemp -d)"

# То же, что в install.sh: на части машин GitHub порт 443 на 127.0.0.2 держит их собственная служба.
mkdir own
printf '#!/bin/sh\n/usr/bin/ss "$@" | grep -v "127.0.0.2:443"\n' >own/ss
chmod 755 own/ss

tar -xf "$FILE" install.sh
PATH="$PWD/own:$PATH" CRM_LANG=en bash install.sh "$FILE"
{ printf '{\n\tlocal_certs\n\tdefault_bind 127.0.0.1\n}\n'; cat /etc/caddy/Caddyfile; } >Caddyfile
cat Caddyfile >/etc/caddy/Caddyfile
echo "127.0.0.1 $HOST" >>/etc/hosts
PATH="$PWD/own:$PATH" crm new main "$HOST" --seed full
for _ in $(seq 60); do curl -fsS --cacert "$CA" "https://$HOST/api/health" >/dev/null 2>&1 && break; sleep 1; done
# Служба рассказывает CRM, можно ли здесь ставить мосты.
systemctl start crm-tend@main.service

NODE_EXTRA_CA_CERTS=$CA /opt/crm/tool/node/bin/node "$HERE/bridges.mjs" walk "https://$HOST" main "$LIST" "$3" "$4"
echo 'Мост проходит путь от установки до удаления'
