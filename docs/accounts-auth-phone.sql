-- «Мы» · добавляет доступ по подтверждённому телефону.
-- Выполните после accounts-auth.sql. Ничего не копирует и не изменяет в таблицах.
begin;
create or replace function we_private.viewer() returns uuid
language plpgsql stable set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if not exists (
    select 1 from auth.users u
    where u.id = me and u.is_anonymous is false
      and (
        (u.email_confirmed_at is not null and nullif(btrim(u.email), '') is not null)
        or
        (u.phone_confirmed_at is not null and nullif(btrim(u.phone), '') is not null)
      )
  ) then
    raise exception 'Войдите с подтверждённой почтой или телефоном' using errcode = '42501';
  end if;
  return me;
end $$;
revoke all on function we_private.viewer() from public, anon, authenticated;
commit;
