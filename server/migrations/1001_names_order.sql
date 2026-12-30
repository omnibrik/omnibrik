-- Порядок названий в списках, как их читает человек: «Команда 2» раньше «Команды 10».
create collation names_ru (provider = icu, locale = 'ru-RU-u-kn-true');
create collation names_en (provider = icu, locale = 'en-US-u-kn-true');
