# Contributing

[По-русски ниже](#как-участвовать)

Thank you for wanting to help. You do not have to write code: a clear description of a problem from real work is just as valuable.

## Report a bug or suggest an idea

Open an [issue](https://github.com/omnibrik/omnibrik-crm/issues) and choose a form. For a bug, say what you did, what you expected and what happened. Remove client names, phones, passwords and keys from screenshots and logs. Report vulnerabilities privately, see [SECURITY.md](SECURITY.md).

## Send a change

1. For anything bigger than a small fix, open an issue first, so that you do not spend a week on something that will not be accepted.
2. Start the project: [Your first change](docs/en/develop/start.md). The rules of the code are in [How it is built](docs/en/develop/architecture.md).
3. Make a branch and keep one change in one request.
4. Add a test. A fix needs a test that fails without it. A new route, operation, field type, step or rule keeps `every-routes` and `every-kinds` red until a test uses it.
5. Run `npm run check`, the tests you touched (`cd server && node --test test/<file>.test.ts`) and `node docs/check.mjs` if you changed the documentation.
6. Commit with a sign-off: `git commit -s`.

What we look at first:

- the change is useful to many companies and has no names of particular roles, tables or businesses in the code;
- existing data, processes and running requests keep working after the update;
- the server checks permissions, not only the interface;
- a new library is really needed and has a free license (MIT, ISC, BSD, Apache-2.0, MPL-2.0, OFL and the like).

You may use AI tools. You answer for the result: read the code, understand it and check that it works.

## Terms for contributors

By adding the line `Signed-off-by: Your Name <you@example.com>` to a commit you accept these terms for everything in it. `git commit -s` adds the line from your git settings. The address becomes public; GitHub offers a [private one](https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-email-preferences/setting-your-commit-email-address).

1. You wrote the change yourself, or you have the right to hand it over on these terms. If your employer has rights to what you write, it has agreed.
2. The change stays yours. You may use it anywhere else as you like.
3. You give the licensor named in [NOTICE.md](NOTICE.md) a perpetual, worldwide, non-exclusive, irrevocable, royalty-free license to use, copy, change, publish, distribute, host and sell the change, alone or as part of other works, to pass these rights on to others, and to release the change under other terms, including commercial ones. The same applies to those of your patents that the change uses, alone or together with the project.
4. You give the change as it is, without any warranty.
5. You understand that the change and the line with your name and address stay public in the history of the project.

Why point 3 is there: under the [license](docs/en/license.md) anyone may install the CRM for free, but only the owner of the project and its partners may host it for others. Without your permission the owner could not host the version with your change.

Forgot the line? `git commit --amend -s` for the last commit, `git rebase --signoff main` for the whole branch.

---

# Как участвовать

Спасибо, что хотите помочь. Писать код не обязательно: понятное описание проблемы из настоящей работы не менее ценно.

## Сообщить об ошибке или предложить идею

Откройте [обращение](https://github.com/omnibrik/omnibrik-crm/issues) и выберите форму. Об ошибке напишите, что вы сделали, чего ждали и что вышло. Сотрите со снимков и из вывода имена клиентов, телефоны, пароли и ключи. Об уязвимости пишите закрыто, см. [SECURITY.md](SECURITY.md).

## Прислать правку

1. Если это больше, чем мелкое исправление, сначала откройте обращение: иначе можно неделю делать то, что не примут.
2. Запустите проект: [Первая правка](docs/ru/develop/start.md). Правила кода собраны в [Устройстве](docs/ru/develop/architecture.md).
3. Сделайте ветку. Одна правка в одном запросе.
4. Добавьте тест. Исправлению нужен тест, который без него падает. Новый адрес, операция, вид поля, шаг или вопрос «Правил» не пройдёт `every-routes` и `every-kinds`, пока его не вызовет хотя бы один тест.
5. Запустите `npm run check`, тесты, которых касались (`cd server && node --test test/<файл>.test.ts`), и `node docs/check.mjs`, если меняли документацию.
6. Подпишите коммит: `git commit -s`.

На что мы смотрим в первую очередь:

- правка полезна многим компаниям, и в коде нет названий конкретных ролей, баз и отраслей;
- данные, процессы и начатые заявки продолжают работать после обновления;
- права проверяет сервер, а не только интерфейс;
- новая библиотека правда нужна и распространяется свободно (MIT, ISC, BSD, Apache-2.0, MPL-2.0, OFL и подобные).

Пользоваться ИИ можно. За результат отвечаете вы: прочитайте код, поймите его и проверьте, что он работает.

## Условия для авторов правок

Строкой `Signed-off-by: Имя <адрес>` в коммите вы принимаете условия, которые приведены выше по-английски. Юридическую силу имеет английский текст, а коротко он говорит вот что:

1. Вы написали правку сами или имеете право её отдать. Если права на ваш код есть у работодателя, он согласен.
2. Правка остаётся вашей: пользуйтесь ею где угодно ещё.
3. Вы навсегда и бесплатно разрешаете владельцу проекта использовать, менять, публиковать, размещать и продавать её, передавать эти права другим и выпускать правку на других условиях, в том числе платных. То же относится к вашим патентам, которые в ней использованы.
4. Правка отдаётся как есть, без гарантий.
5. Правка и строка с вашим именем и адресом навсегда останутся в открытой истории проекта.

Зачем третий пункт: по [лицензии](docs/ru/license.md) ставить CRM себе может кто угодно бесплатно, а размещать её для других могут только владелец проекта и его партнёры. Без вашего разрешения он не смог бы разместить версию с вашей правкой.

Строку добавляет `git commit -s`. Адрес станет виден всем, но GitHub умеет давать [закрытый](https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-email-preferences/setting-your-commit-email-address).

Забыли строку? Для последнего коммита `git commit --amend -s`, для всей ветки `git rebase --signoff main`.
