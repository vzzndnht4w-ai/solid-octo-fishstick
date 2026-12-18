-- «Мы» · счета и кошельки раздельного журнала. Установите после accounts-auth-trash.sql.
-- Существующие операции остаются без счёта. Начальные остатки не создаются.
begin;
do $$
begin
  if pg_catalog.to_regclass('we_private.transfers') is not null then
    raise exception 'Переводы уже установлены. Не запускайте исходную настройку счетов повторно';
  end if;
  if not exists (select 1 from pg_catalog.pg_attribute a
      where a.attrelid = pg_catalog.to_regclass('we_private.entries')
        and a.attname = 'deleted_at' and not a.attisdropped) then
    raise exception 'Сначала установите SQL корзины отдельных аккаунтов';
  end if;
end $$;

create table if not exists we_private.wallets (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users(id) on delete cascade,
  pair_id uuid,
  scope text not null check (scope in ('personal','shared')),
  name text not null check (char_length(name) between 1 and 48 and name ~ '[^[:space:]]'),
  kind text not null check (kind in ('cash','card','other')),
  archived_at timestamptz,
  check ((scope = 'personal') = (pair_id is null))
);
alter table we_private.wallets enable row level security;
revoke all on we_private.wallets from public, anon, authenticated;
alter table we_private.entries
  add column if not exists wallet_id uuid references we_private.wallets(id) on delete set null;
create index if not exists we_wallet_owner on we_private.wallets (owner);
create index if not exists we_wallet_pair on we_private.wallets (pair_id) where pair_id is not null;
create index if not exists we_wallet_entries on we_private.entries (wallet_id) where wallet_id is not null;

create or replace function public.we_wallet_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid;
begin
  select m.pair_id into pair from we_private.members m where m.user_id = me;
  return (select coalesce(jsonb_agg(
    jsonb_build_object('id',w.id,'owner',w.owner,'scope',w.scope,'name',w.name,
      'kind',w.kind,'archived_at',w.archived_at,'balance', totals.balance)
    order by w.archived_at nulls first, w.name, w.id), '[]'::jsonb)
    from we_private.wallets w
    cross join lateral (
      select coalesce(sum(case when e.kind = 'income' then e.amount else -e.amount end), 0)::text as balance
      from we_private.entries e
      where e.wallet_id = w.id and e.deleted_at is null and e.scope = w.scope
        and e.pair_id is not distinct from w.pair_id
        and (w.scope = 'shared' or e.owner = w.owner)
    ) totals
    where (w.scope = 'personal' and w.owner = me)
       or (w.scope = 'shared' and w.pair_id = pair));
end $$;

create or replace function public.we_wallet_save(p_id uuid, p_scope text, p_name text, p_kind text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid; result jsonb; label text := btrim(p_name);
begin
  if label is null or char_length(label) not between 1 and 48 or label !~ '[^[:space:]]' then
    raise exception 'Укажите название счёта длиной от 1 до 48 знаков' using errcode = '22023';
  end if;
  if p_scope is null or p_scope not in ('personal','shared') or
     p_kind is null or p_kind not in ('cash','card','other') then
    raise exception 'Выберите область и тип счёта' using errcode = '22023';
  end if;
  if p_scope = 'shared' then
    select m.pair_id into pair from we_private.members m where m.user_id = me;
    if pair is null then raise exception 'Сначала создайте пару или присоединитесь к ней'; end if;
  end if;
  insert into we_private.wallets as w (id, owner, pair_id, scope, name, kind)
    values (coalesce(p_id,gen_random_uuid()), me, pair, p_scope, label, p_kind)
    on conflict (id) do update set name = excluded.name, kind = excluded.kind
    where w.owner = me and w.archived_at is null and w.scope = excluded.scope
      and w.pair_id is not distinct from excluded.pair_id
    returning jsonb_build_object('id',w.id,'owner',w.owner,'scope',w.scope,'name',w.name,
      'kind',w.kind,'archived_at',w.archived_at) into result;
  if result is null then raise exception 'Счёт недоступен для изменения' using errcode = '42501'; end if;
  return result;
end $$;

create or replace function public.we_wallet_set_archived(p_id uuid, p_archived boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  if p_archived is null then raise exception 'Укажите действие со счётом' using errcode = '22023'; end if;
  update we_private.wallets w
    set archived_at = case when p_archived then coalesce(w.archived_at,clock_timestamp()) end
    where w.id = p_id and w.owner = me and (w.scope = 'personal' or w.pair_id = (
      select m.pair_id from we_private.members m where m.user_id = me
    ));
  if not found then raise exception 'Счёт недоступен для изменения' using errcode = '42501'; end if;
  return jsonb_build_object('id',p_id);
end $$;

-- Только внутренний помощник; обе публичные версии сохраняют прежнюю проверку автора/корзины.
create or replace function we_private.entry_save_wallet(
  p_id uuid, p_date date, p_amount bigint, p_kind text, p_title text, p_scope text,
  p_wallet_id uuid, p_keep_wallet boolean
) returns jsonb language plpgsql set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid; result jsonb; prior_wallet uuid;
begin
  if p_scope = 'shared' then
    select m.pair_id into pair from we_private.members m where m.user_id = me;
    if pair is null then raise exception 'Сначала создайте пару или присоединитесь к ней'; end if;
  end if;
  if p_wallet_id is not null then
    -- Сериализуем правку операции с корзиной, а новый выбор счёта с его архивацией.
    select e.wallet_id into prior_wallet from we_private.entries e
      where e.id = p_id and e.owner = me and e.deleted_at is null for update;
    perform 1 from we_private.wallets w where w.id = p_wallet_id and w.scope = p_scope
      and (w.archived_at is null or w.id = prior_wallet)
      and ((w.scope = 'personal' and w.owner = me) or (w.scope = 'shared' and w.pair_id = pair))
      for share;
    if not found then raise exception 'Счёт недоступен для этой операции' using errcode = '42501'; end if;
  end if;
  insert into we_private.entries as e (id, owner, pair_id, date, amount, kind, title, scope, wallet_id)
    values (coalesce(p_id,gen_random_uuid()), me, pair, p_date, p_amount, p_kind, btrim(p_title), p_scope, p_wallet_id)
    on conflict (id) do update set pair_id = excluded.pair_id, date = excluded.date,
      amount = excluded.amount, kind = excluded.kind, title = excluded.title, scope = excluded.scope,
      wallet_id = case when p_keep_wallet then e.wallet_id else excluded.wallet_id end
    where e.owner = me and e.deleted_at is null
      and (not p_keep_wallet or e.wallet_id is null or (
        e.scope = excluded.scope and e.pair_id is not distinct from excluded.pair_id
      ))
    returning jsonb_build_object('id',e.id,'owner',e.owner,'date',e.date,'amount',e.amount,
      'kind',e.kind,'title',e.title,'scope',e.scope,'wallet_id',e.wallet_id) into result;
  if result is null then raise exception
    'Операцию может изменить только автор вне корзины. Чтобы изменить область операции со счётом, откройте её в новой версии'
    using errcode = '42501';
  end if;
  return result;
end $$;
revoke all on function we_private.entry_save_wallet(uuid,date,bigint,text,text,text,uuid,boolean)
  from public, anon, authenticated;

create or replace function public.we_entry_save(
  p_id uuid, p_date date, p_amount bigint, p_kind text, p_title text, p_scope text
) returns jsonb language sql security definer set search_path = '' as $$
  select we_private.entry_save_wallet(p_id,p_date,p_amount,p_kind,p_title,p_scope,null,true);
$$;

create or replace function public.we_entry_save_with_wallet(
  p_id uuid, p_date date, p_amount bigint, p_kind text, p_title text, p_scope text, p_wallet_id uuid
) returns jsonb language sql security definer set search_path = '' as $$
  select we_private.entry_save_wallet(p_id,p_date,p_amount,p_kind,p_title,p_scope,p_wallet_id,false);
$$;

create or replace function public.we_entry_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  return (select coalesce(jsonb_agg(
    jsonb_build_object('id',e.id,'owner',e.owner,'date',e.date,'amount',e.amount,
      'kind',e.kind,'title',e.title,'scope',e.scope,'wallet_id',e.wallet_id)
    order by e.date desc, e.id), '[]'::jsonb)
    from we_private.entries e where e.deleted_at is null and (
      e.owner = me or (e.scope = 'shared' and e.pair_id =
        (select m.pair_id from we_private.members m where m.user_id = me))
    ));
end $$;

create or replace function public.we_entry_trash() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  return (select coalesce(jsonb_agg(
    jsonb_build_object('id',e.id,'owner',e.owner,'date',e.date,'amount',e.amount,
      'kind',e.kind,'title',e.title,'scope',e.scope,'wallet_id',e.wallet_id,
      'deleted_at',e.deleted_at,'expires_at', e.deleted_at + interval '720 hours')
    order by e.deleted_at desc, e.id), '[]'::jsonb)
    from we_private.entries e
    where e.owner = me and e.deleted_at > statement_timestamp() - interval '720 hours');
end $$;

revoke all on function public.we_wallet_list(), public.we_wallet_save(uuid,text,text,text),
  public.we_wallet_set_archived(uuid,boolean), public.we_entry_save(uuid,date,bigint,text,text,text),
  public.we_entry_save_with_wallet(uuid,date,bigint,text,text,text,uuid),
  public.we_entry_list(), public.we_entry_trash() from public, anon, authenticated;
grant execute on function public.we_wallet_list(), public.we_wallet_save(uuid,text,text,text),
  public.we_wallet_set_archived(uuid,boolean), public.we_entry_save(uuid,date,bigint,text,text,text),
  public.we_entry_save_with_wallet(uuid,date,bigint,text,text,text,uuid),
  public.we_entry_list(), public.we_entry_trash() to authenticated;
notify pgrst, 'reload schema';
commit;
