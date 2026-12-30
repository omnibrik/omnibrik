#!/bin/sh
# У каждого коммита запроса есть строка Signed-off-by с адресом автора. Запуск: signoff.sh <от> <до>
set -eu
bad=0
for c in $(git rev-list --no-merges "$1..$2"); do
  email=$(git show -s --format=%ae "$c")
  if ! git show -s --format=%B "$c" | grep -i '^Signed-off-by: ' | grep -qiF "<$email>"; then
    echo "Нет подписи / missing sign-off: $(git show -s --format='%h %s' "$c")"
    bad=1
  fi
done
if [ "$bad" = 1 ]; then
  echo
  echo 'Что это и как исправить: CONTRIBUTING.md. Для всей ветки: git rebase --signoff main'
  echo 'What it is and how to fix it: CONTRIBUTING.md. For the whole branch: git rebase --signoff main'
  exit 1
fi
echo 'Подписи на месте'
