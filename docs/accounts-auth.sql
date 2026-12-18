-- «Мы» · отдельное пространство с авторизацией. Выполните в Supabase SQL Editor.
-- В Auth включите подтверждение почты. Старые records и локальные операции не переносятся.
-- Здесь суммы и названия хранятся на сервере открытым текстом. Доступ через RPC.
begin;
-- Повторный запуск исходной настройки не должен откатывать права и скрытие корзины.
do $$
begin
  if exists (select 1 from pg_catalog.pg_attribute a
      where a.attrelid = pg_catalog.to_regclass('we_private.entries')
        and a.attname = 'deleted_at' and not a.attisdropped) then
    raise exception 'Корзина уже установлена. Не запускайте исходную настройку повторно';
  end if;
end $$;

create schema if not exists we_private;
revoke all on schema we_private from public, anon, authenticated;

-- Одна пара на человека, два фиксированных места. Код хранится только как SHA-256.
create table if not exists we_private.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  pair_id uuid not null default gen_random_uuid(),
  seat smallint not null default 1 check (seat in (1, 2)),
  invite_hash bytea unique,
  valid_until timestamptz,
  unique (pair_id, seat),
  check (invite_hash is null or (seat = 1 and valid_until is not null))
);
create table if not exists we_private.entries (
  id uuid primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  pair_id uuid,
  date date not null check (date between date '0001-01-01' and date '9999-12-31'),
  amount bigint not null check (amount between 1 and 9007199254740991),
  kind text not null check (kind in ('income','expense')),
  title text not null check (char_length(title) between 1 and 150 and title ~ '[^[:space:]]'),
  scope text not null check (scope in ('personal','shared')),
  check ((scope = 'personal') = (pair_id is null))
);
create index if not exists we_owner_entries on we_private.entries(owner, date);
create index if not exists we_pair_entries on we_private.entries(pair_id, date) where pair_id is not null;
alter table we_private.members enable row level security;
alter table we_private.entries enable row level security;
revoke all on we_private.members, we_private.entries from public, anon, authenticated;

-- Установка по умолчанию. Не заменяем viewer, если уже обновили правила входа.
do $init_viewer$
begin
  if pg_catalog.to_regprocedure('we_private.viewer()') is null then
    create function we_private.viewer() returns uuid
    language plpgsql stable set search_path = '' as $viewer$
    declare me uuid := auth.uid();
    begin
      if not exists (select 1 from auth.users u where u.id = me
          and u.email_confirmed_at is not null and nullif(u.email, '') is not null) then
        raise exception 'Войдите с подтверждённой почтой' using errcode = '42501';
      end if;
      return me;
    end $viewer$;
  end if;
end $init_viewer$;
revoke all on function we_private.viewer() from public, anon, authenticated;

create or replace function public.we_pair_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  return (select jsonb_build_object('id', pair_id, 'members', count(*))
          from we_private.members
          where pair_id = (select pair_id from we_private.members where user_id = me)
          group by pair_id);
end $$;

create or replace function public.we_pair_create() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  insert into we_private.members (user_id) values (me) on conflict (user_id) do nothing;
  return public.we_pair_state();
end $$;

create or replace function public.we_pair_invite() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := we_private.viewer();
  pair uuid;
  code text := replace(gen_random_uuid()::text, '-', '');
begin
  select pair_id into pair from we_private.members where user_id = me and seat = 1 for update;
  if pair is null then raise exception 'Создать приглашение может основатель пары'; end if;
  if exists (select 1 from we_private.members where pair_id = pair and seat = 2) then
    raise exception 'В паре уже два участника';
  end if;
  update we_private.members set invite_hash = sha256(convert_to(code,'UTF8')),
      valid_until = clock_timestamp() + interval '24 hours' where user_id = me;
  return to_jsonb(code);
end $$;

create or replace function public.we_pair_join(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid;
begin
  if exists (select 1 from we_private.members where user_id = me) then
    raise exception 'Вы уже состоите в паре';
  end if;
  -- Погашение кода и добавление участника происходят в одной транзакции.
  update we_private.members set invite_hash = null, valid_until = null
    where invite_hash = sha256(convert_to(lower(btrim(p_code)), 'UTF8'))
      and valid_until > clock_timestamp() and seat = 1 and user_id <> me
    returning pair_id into pair;
  if pair is null then raise exception 'Код приглашения недействителен или истёк'; end if;
  insert into we_private.members (user_id, pair_id, seat) values (me, pair, 2);
  return public.we_pair_state();
end $$;

create or replace function public.we_entry_save(
  p_id uuid, p_date date, p_amount bigint, p_kind text, p_title text, p_scope text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid; result jsonb;
begin
  if p_scope = 'shared' then
    select pair_id into pair from we_private.members where user_id = me;
    if pair is null then raise exception 'Сначала создайте пару или присоединитесь к ней'; end if;
  end if;
  insert into we_private.entries as e (id, owner, pair_id, date, amount, kind, title, scope)
    values (coalesce(p_id,gen_random_uuid()), me, pair, p_date, p_amount, p_kind, btrim(p_title), p_scope)
    on conflict (id) do update set pair_id = excluded.pair_id, date = excluded.date,
      amount = excluded.amount, kind = excluded.kind, title = excluded.title, scope = excluded.scope
    where e.owner = me
    returning to_jsonb(e) - 'pair_id' into result;
  if result is null then raise exception 'Изменять запись может только автор' using errcode = '42501'; end if;
  return result;
end $$;

create or replace function public.we_entry_delete(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  delete from we_private.entries where id = p_id and owner = me;
  if not found then raise exception 'Запись недоступна' using errcode = '42501'; end if;
  return jsonb_build_object('id', p_id);
end $$;

create or replace function public.we_entry_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  return (select coalesce(jsonb_agg(to_jsonb(e) - 'pair_id' order by e.date desc, e.id), '[]'::jsonb)
          from we_private.entries e
          where e.owner = me or (e.scope = 'shared' and e.pair_id =
            (select pair_id from we_private.members where user_id = me)));
end $$;

revoke all on function public.we_pair_state(), public.we_pair_create(), public.we_pair_invite(),
  public.we_pair_join(text), public.we_entry_save(uuid,date,bigint,text,text,text),
  public.we_entry_delete(uuid), public.we_entry_list() from public, anon, authenticated;
grant execute on function public.we_pair_state(), public.we_pair_create(), public.we_pair_invite(),
  public.we_pair_join(text), public.we_entry_save(uuid,date,bigint,text,text,text),
  public.we_entry_delete(uuid), public.we_entry_list() to authenticated;
notify pgrst, 'reload schema';
commit;
