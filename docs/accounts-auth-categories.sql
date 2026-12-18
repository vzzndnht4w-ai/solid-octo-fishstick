-- «Мы» · пользовательские категории раздельного журнала. После accounts-auth-adjustments.sql.
-- Прежние операции остаются без категории. Нет переноса локальных записей и автоматического наполнения.
begin;
do $$
begin
  if pg_catalog.to_regclass('we_private.wallet_adjustments') is null then
    raise exception 'Сначала установите SQL корректировок личных счетов';
  end if;
end $$;

create table if not exists we_private.categories (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users(id) on delete cascade,
  pair_id uuid,
  scope text not null check (scope in ('personal','shared')),
  kind text not null check (kind in ('income','expense')),
  name text not null check (char_length(name) between 1 and 48 and name ~ '[^[:space:]]'),
  archived_at timestamptz,
  check ((scope='personal') = (pair_id is null))
);
alter table we_private.categories enable row level security;
revoke all on we_private.categories from public, anon, authenticated;
alter table we_private.entries
  add column if not exists category_id uuid references we_private.categories(id) on delete set null;
create index if not exists we_category_owner on we_private.categories(owner);
create index if not exists we_category_pair on we_private.categories(pair_id) where pair_id is not null;
create index if not exists we_category_entries on we_private.entries(category_id)
  where category_id is not null;

create or replace function public.we_category_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid;
begin
  select m.pair_id into pair from we_private.members m where m.user_id=me;
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id',c.id,'owner',c.owner,'scope',c.scope,'kind',c.kind,'name',c.name,'archived_at',c.archived_at)
    order by c.archived_at nulls first,c.name,c.id),'[]'::jsonb)
    from we_private.categories c
    where (c.scope='personal' and c.owner=me) or (c.scope='shared' and c.pair_id=pair));
end $$;

create or replace function public.we_category_save(p_id uuid,p_scope text,p_kind text,p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid; label text := btrim(p_name); result jsonb;
begin
  if label is null or char_length(label) not between 1 and 48 or label !~ '[^[:space:]]' then
    raise exception 'Укажите название категории длиной от 1 до 48 знаков' using errcode = '22023';
  end if;
  if p_scope is null or p_scope not in ('personal','shared') or
      p_kind is null or p_kind not in ('income','expense') then
    raise exception 'Выберите область и вид категории' using errcode = '22023';
  end if;
  if p_scope='shared' then
    select m.pair_id into pair from we_private.members m where m.user_id=me for share;
    if pair is null then raise exception 'Сначала создайте пару или присоединитесь к ней'; end if;
  end if;
  insert into we_private.categories as c (id,owner,pair_id,scope,kind,name)
    values (coalesce(p_id,gen_random_uuid()),me,pair,p_scope,p_kind,label)
    on conflict (id) do update set name=excluded.name
    where c.owner=me and c.archived_at is null and c.scope=excluded.scope and c.kind=excluded.kind
      and c.pair_id is not distinct from excluded.pair_id
    returning jsonb_build_object('id',c.id,'owner',c.owner,'scope',c.scope,'kind',c.kind,
      'name',c.name,'archived_at',c.archived_at) into result;
  if result is null then raise exception 'Категория недоступна для изменения' using errcode = '42501'; end if;
  return result;
end $$;

create or replace function public.we_category_set_archived(p_id uuid,p_archived boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid;
begin
  if p_archived is null then raise exception 'Укажите действие с категорией' using errcode = '22023'; end if;
  select m.pair_id into pair from we_private.members m where m.user_id=me for share;
  update we_private.categories c
    set archived_at=case when p_archived then coalesce(c.archived_at,clock_timestamp()) end
    where c.id=p_id and c.owner=me and (c.scope='personal' or (c.scope='shared' and c.pair_id=pair));
  if not found then raise exception 'Категория недоступна для изменения' using errcode = '42501'; end if;
  return jsonb_build_object('id',p_id);
end $$;

-- Единственная запись атомарно обновляет сумму, счёт и категорию; три версии RPC используют её.
create or replace function we_private.entry_save_details(
  p_id uuid,p_date date,p_amount bigint,p_kind text,p_title text,p_scope text,
  p_wallet_id uuid,p_category_id uuid,p_keep_wallet boolean,p_keep_category boolean
) returns jsonb language plpgsql set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid; result jsonb; prior_wallet uuid; prior_category uuid;
begin
  if p_scope='shared' then
    select m.pair_id into pair from we_private.members m where m.user_id=me for share;
    if pair is null then raise exception 'Сначала создайте пару или присоединитесь к ней'; end if;
  end if;
  if p_wallet_id is not null or p_category_id is not null then
    -- Сначала операция, затем счёт и категория. Архивирование не пересекается с добавлением новой связи.
    select e.wallet_id,e.category_id into prior_wallet,prior_category from we_private.entries e
      where e.id=p_id and e.owner=me and e.deleted_at is null for update;
  end if;
  if p_wallet_id is not null then
    perform 1 from we_private.wallets w where w.id=p_wallet_id and w.scope=p_scope
      and (w.archived_at is null or w.id=prior_wallet)
      and ((w.scope='personal' and w.owner=me) or (w.scope='shared' and w.pair_id=pair))
      for share;
    if not found then raise exception 'Счёт недоступен для этой операции' using errcode = '42501'; end if;
  end if;
  if p_category_id is not null then
    perform 1 from we_private.categories c where c.id=p_category_id and c.scope=p_scope and c.kind=p_kind
      and (c.archived_at is null or c.id=prior_category)
      and ((c.scope='personal' and c.owner=me) or (c.scope='shared' and c.pair_id=pair))
      for share;
    if not found then raise exception 'Категория недоступна для этой операции' using errcode = '42501'; end if;
  end if;
  insert into we_private.entries as e (id,owner,pair_id,date,amount,kind,title,scope,wallet_id,category_id)
    values (coalesce(p_id,gen_random_uuid()),me,pair,p_date,p_amount,p_kind,btrim(p_title),p_scope,
      p_wallet_id,p_category_id)
    on conflict (id) do update set pair_id=excluded.pair_id,date=excluded.date,amount=excluded.amount,
      kind=excluded.kind,title=excluded.title,scope=excluded.scope,
      wallet_id=case when p_keep_wallet then e.wallet_id else excluded.wallet_id end,
      category_id=case when p_keep_category then e.category_id else excluded.category_id end
    where e.owner=me and e.deleted_at is null
      and (not p_keep_wallet or e.wallet_id is null or (
        e.scope=excluded.scope and e.pair_id is not distinct from excluded.pair_id
      ))
      and (not p_keep_category or e.category_id is null or (
        e.scope=excluded.scope and e.pair_id is not distinct from excluded.pair_id and e.kind=excluded.kind
      ))
    returning jsonb_build_object('id',e.id,'owner',e.owner,'date',e.date,'amount',e.amount,
      'kind',e.kind,'title',e.title,'scope',e.scope,'wallet_id',e.wallet_id,'category_id',e.category_id)
    into result;
  if result is null then
    raise exception 'Операцию может изменить только автор вне корзины. Для смены вида или области операции со счётом или категорией используйте новую версию'
      using errcode = '42501';
  end if;
  return result;
end $$;

-- Старые публичные RPC уже вызывают этот помощник. Они ничего не меняют в категории.
create or replace function we_private.entry_save_wallet(
  p_id uuid,p_date date,p_amount bigint,p_kind text,p_title text,p_scope text,
  p_wallet_id uuid,p_keep_wallet boolean
) returns jsonb language sql set search_path = '' as $$
  select we_private.entry_save_details(p_id,p_date,p_amount,p_kind,p_title,p_scope,
    p_wallet_id,null,p_keep_wallet,true);
$$;
revoke all on function we_private.entry_save_details(uuid,date,bigint,text,text,text,uuid,uuid,boolean,boolean),
  we_private.entry_save_wallet(uuid,date,bigint,text,text,text,uuid,boolean) from public, anon, authenticated;

create or replace function public.we_entry_save_with_category(
  p_id uuid,p_date date,p_amount bigint,p_kind text,p_title text,p_scope text,p_wallet_id uuid,p_category_id uuid
) returns jsonb language sql security definer set search_path = '' as $$
  select we_private.entry_save_details(p_id,p_date,p_amount,p_kind,p_title,p_scope,
    p_wallet_id,p_category_id,false,false);
$$;

create or replace function public.we_entry_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id',e.id,'owner',e.owner,'date',e.date,'amount',e.amount,'kind',e.kind,
      'title',e.title,'scope',e.scope,'wallet_id',e.wallet_id,'category_id',e.category_id)
    order by e.date desc,e.id),'[]'::jsonb)
    from we_private.entries e where e.deleted_at is null and (
      e.owner=me or (e.scope='shared' and e.pair_id=
        (select m.pair_id from we_private.members m where m.user_id=me))
    ));
end $$;

create or replace function public.we_entry_trash() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id',e.id,'owner',e.owner,'date',e.date,'amount',e.amount,'kind',e.kind,
      'title',e.title,'scope',e.scope,'wallet_id',e.wallet_id,'category_id',e.category_id,
      'deleted_at',e.deleted_at,'expires_at',e.deleted_at+interval '720 hours')
    order by e.deleted_at desc,e.id),'[]'::jsonb)
    from we_private.entries e where e.owner=me and e.deleted_at>statement_timestamp()-interval '720 hours');
end $$;

revoke all on function public.we_category_list(), public.we_category_save(uuid,text,text,text),
  public.we_category_set_archived(uuid,boolean), public.we_entry_save_with_category(uuid,date,bigint,text,text,text,uuid,uuid),
  public.we_entry_list(), public.we_entry_trash() from public, anon, authenticated;
grant execute on function public.we_category_list(), public.we_category_save(uuid,text,text,text),
  public.we_category_set_archived(uuid,boolean), public.we_entry_save_with_category(uuid,date,bigint,text,text,text,uuid,uuid),
  public.we_entry_list(), public.we_entry_trash() to authenticated;
notify pgrst, 'reload schema';
commit;
