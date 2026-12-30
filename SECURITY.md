# Security

[По-русски ниже](#безопасность)

## Report a vulnerability

Please do not open a public issue. Use private reporting on GitHub: the **Security** tab of the repository, **Report a vulnerability**. Only the maintainers see it.

Tell us which version you use, what an attacker needs, what they get and how to repeat it. Do not send real data of real people.

What happens next:

- we reply within 5 working days and say whether we could repeat it;
- we agree with you on when to make it public, usually within 90 days or as soon as a fix is out;
- we name you in the release notes if you want us to.

There is no reward programme.

## Research in good faith

Test your own installation, not someone else’s. Do not read other people’s data, do not break the service, stop as soon as you have proved the problem. We will not take legal action against those who follow these rules.

## Which versions get fixes

The latest release. An update from any earlier version takes one press of a button, so older ones do not get separate fixes.

## What we consider a vulnerability

- Reading or changing something that a person’s role, key, module or client link does not allow.
- Getting around sign-in, the second step or viewing limits.
- Leaving the sandbox of process code or a module.
- Reaching the internal network from a process, a webhook or a letter.
- Secrets in answers, logs, exports or notifications.

Not a vulnerability: what an administrator or the owner of the server can do by design. They can read the database, and no program can prevent that.

## For those who run the CRM

Backups, https, the second step and hidden fields are described in [Production server](docs/en/server.md) and [Protecting data](docs/en/admin/security.md).

---

# Безопасность

## Сообщить об уязвимости

Не пишите о ней открыто. На GitHub есть закрытая форма: вкладка **Security** проекта, **Report a vulnerability**. Её видят только ведущие проекта.

Укажите версию, что нужно злоумышленнику, что он получит и как это повторить. Не присылайте настоящие данные настоящих людей.

Что будет дальше:

- мы ответим в течение 5 рабочих дней и скажем, получилось ли повторить;
- договоримся, когда рассказать об этом всем: обычно не позже 90 дней или сразу после исправления;
- назовём вас в описании выпуска, если вы этого хотите.

Денежных наград нет.

## Честная проверка

Проверяйте свою установку, а не чужую. Не читайте чужие данные, не мешайте работе и остановитесь, как только доказали проблему. К тем, кто так и делает, претензий у нас не будет.

## Какие версии исправляют

Последнюю. С любой прежней на неё переходят одним нажатием, поэтому старые отдельно не исправляем.

## Что мы считаем уязвимостью

- Прочитать или изменить то, чего не разрешает роль, ключ, модуль или ссылка клиента.
- Обойти вход, второй шаг или пределы просмотров.
- Выйти из песочницы кода процесса или модуля.
- Добраться до внутренней сети через процесс, веб-хук или письмо.
- Увидеть секрет в ответе, журнале, выгрузке или уведомлении.

Не уязвимость: то, что администратор и хозяин сервера могут по своей роли. База данных им открыта, и никакая программа этого не изменит.

## Тем, у кого CRM работает

Про копии, https, второй шаг и скрытые поля написано в [Рабочем сервере](docs/ru/server.md) и [Защите данных](docs/ru/admin/security.md).
