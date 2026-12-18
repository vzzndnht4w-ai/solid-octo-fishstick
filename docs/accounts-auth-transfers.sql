-- «Мы» · переводы между счетами раздельного журнала. Установите после accounts-auth-wallets.sql.
-- Перевод — одна строка учёта. Никаких переводов денег через банк, импорта или начальных остатков.
begin;
do $$
begin
  if pg_catalog.to_regclass('we_private.wallet_adjustments') is not null then
    raise exception 'Корректировки остатков уже установлены. Не запускайте настройку переводов повторно';
  end if;
  if pg_catalog.to_regclass('we_private.wallets') is null then
    raise exception 'Сначала установите SQL счетов отдельных аккаунтов';
  end if;
end $$;

create table if not exists we_private.transfers (
  id uuid primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  pair_id uuid,
  scope text not null check (scope in ('personal','shared')),
  date date not null check (date between date '0001-01-01' and date '9999-12-31'),
  amount bigint not null check (amount between 1 and 9007199254740991),
  title text not null check (char_length(title) <= 150),
  from_wallet_id uuid not null references we_private.wallets(id) on delete cascade,
  to_wallet_id uuid not null references we_private.wallets(id) on delete cascade,
  check (from_wallet_id <> to_wallet_id),
  check ((scope = 'personal') = (pair_id is null))
);
alter table we_private.transfers enable row level security;
revoke all on we_private.transfers from public, anon, authenticated;
create index if not exists we_transfer_from_wallet on we_private.transfers (from_wallet_id);
create index if not exists we_transfer_to_wallet on we_private.transfers (to_wallet_id);
create index if not exists we_transfer_owner_date on we_private.transfers (owner,date);
create index if not exists we_transfer_pair_date on we_private.transfers (pair_id,date) where pair_id is not null;

create or replace function we_private.transfer_json(t we_private.transfers) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id',t.id,'owner',t.owner,'scope',t.scope,'kind','transfer','date',t.date,
    'amount',t.amount,'title',t.title,'from_wallet_id',t.from_wallet_id,'to_wallet_id',t.to_wallet_id);
$$;
revoke all on function we_private.transfer_json(we_private.transfers) from public, anon, authenticated;

-- Только точный повтор команды автора, которому эта операция по-прежнему доступна.
create or replace function we_private.transfer_retry(
  p_id uuid, p_date date, p_amount bigint, p_title text, p_from_wallet_id uuid, p_to_wallet_id uuid,
  p_me uuid, p_pair uuid
) returns jsonb language sql stable set search_path = '' as $$
  select we_private.transfer_json(t) from we_private.transfers t
    where t.id=p_id and t.owner=p_me and (t.scope='personal' or (t.scope='shared' and t.pair_id=p_pair))
      and t.date=p_date and t.amount=p_amount and t.title=p_title
      and t.from_wallet_id=p_from_wallet_id and t.to_wallet_id=p_to_wallet_id;
$$;
revoke all on function we_private.transfer_retry(uuid,date,bigint,text,uuid,uuid,uuid,uuid)
  from public, anon, authenticated;

create or replace function public.we_transfer_create(
  p_id uuid, p_date date, p_amount bigint, p_title text, p_from_wallet_id uuid, p_to_wallet_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := we_private.viewer(); pair uuid; movement we_private.transfers; w record;
  label text := btrim(coalesce(p_title,'')); result jsonb;
  wallet_count int := 0; domain text; allowed boolean := true;
begin
  if p_id is null then raise exception 'Укажите номер запроса перевода' using errcode = '22023'; end if;
  if p_date is null or p_date not between date '0001-01-01' and date '9999-12-31' then
    raise exception 'Укажите дату перевода' using errcode = '22023';
  end if;
  if p_amount is null or p_amount not between 1 and 9007199254740991 then
    raise exception 'Укажите положительную сумму перевода в копейках' using errcode = '22023';
  end if;
  if char_length(label) > 150 then raise exception 'Подпись не должна превышать 150 знаков' using errcode = '22023'; end if;
  if p_from_wallet_id is null or p_to_wallet_id is null or p_from_wallet_id = p_to_wallet_id then
    raise exception 'Выберите два разных счёта' using errcode = '22023';
  end if;
  select m.pair_id into pair from we_private.members m where m.user_id = me for share;
  result := we_private.transfer_retry(p_id,p_date,p_amount,label,p_from_wallet_id,p_to_wallet_id,me,pair);
  if result is not null then return result; end if;

  -- Блокируем обе доступные строки в порядке UUID. Архивация дождётся записи перевода или опередит её.
  for w in select a.scope,a.archived_at from we_private.wallets a
      where a.id in (p_from_wallet_id,p_to_wallet_id)
        and ((a.scope='personal' and a.owner=me) or (a.scope='shared' and a.pair_id=pair))
      order by a.id for share loop
    wallet_count := wallet_count + 1;
    if w.archived_at is not null or (domain is not null and w.scope <> domain) then allowed := false; end if;
    domain := w.scope;
  end loop;
  if wallet_count = 2 and allowed then
    insert into we_private.transfers (id,owner,pair_id,scope,date,amount,title,from_wallet_id,to_wallet_id)
      values (p_id,me,case when domain='shared' then pair end,
        domain,p_date,p_amount,label,p_from_wallet_id,p_to_wallet_id)
      on conflict (id) do nothing returning * into movement;
    if found then return we_private.transfer_json(movement); end if;
  end if;

  -- Первый запрос мог завершиться в ожидании блокировки/конфликта, в том числе перед архивацией.
  result := we_private.transfer_retry(p_id,p_date,p_amount,label,p_from_wallet_id,p_to_wallet_id,me,pair);
  if result is not null then return result; end if;
  if wallet_count <> 2 or not allowed then
    raise exception 'Для перевода нужны два доступных счёта в одной области' using errcode = '42501';
  end if;
  raise exception 'Такой запрос перевода уже использован или недоступен' using errcode = '42501';
end $$;

create or replace function public.we_transfer_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid;
begin
  select m.pair_id into pair from we_private.members m where m.user_id = me;
  return (select coalesce(jsonb_agg(we_private.transfer_json(t) order by t.date desc,t.id), '[]'::jsonb)
    from we_private.transfers t
    where (t.scope='personal' and t.owner=me) or (t.scope='shared' and t.pair_id=pair));
end $$;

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
      select coalesce(sum(moves.delta),0)::text as balance from (
        select case when e.kind='income' then e.amount else -e.amount end as delta
        from we_private.entries e
        where e.wallet_id=w.id and e.deleted_at is null and e.scope=w.scope
          and e.pair_id is not distinct from w.pair_id and (w.scope='shared' or e.owner=w.owner)
        union all
        select -t.amount from we_private.transfers t where t.from_wallet_id=w.id and t.scope=w.scope
          and t.pair_id is not distinct from w.pair_id and (w.scope='shared' or t.owner=w.owner)
        union all
        select t.amount from we_private.transfers t where t.to_wallet_id=w.id and t.scope=w.scope
          and t.pair_id is not distinct from w.pair_id and (w.scope='shared' or t.owner=w.owner)
      ) moves
    ) totals
    where (w.scope='personal' and w.owner=me) or (w.scope='shared' and w.pair_id=pair));
end $$;

revoke all on function public.we_transfer_create(uuid,date,bigint,text,uuid,uuid),
  public.we_transfer_list(), public.we_wallet_list() from public, anon, authenticated;
grant execute on function public.we_transfer_create(uuid,date,bigint,text,uuid,uuid),
  public.we_transfer_list(), public.we_wallet_list() to authenticated;
notify pgrst, 'reload schema';
commit;
