-- У каждой компании своя «Касса»: название счёта не повторяется внутри компании, а не во всей системе.
drop index accounts_name;
create unique index accounts_name on accounts (company_id, lower(name)) where archived_at is null;
