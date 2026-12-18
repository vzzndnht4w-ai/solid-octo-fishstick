-- «Мы» · начальный остаток и сверка личного счёта. Установите после accounts-auth-transfers.sql.
-- Все изменения записываются отдельно от доходов, расходов и переводов.
begin;
do $$
begin
  if pg_catalog.to_regclass('we_private.transfers') is null then
    raise exception 'Сначала установите SQL переводов между счетами';
  end if;
end $$;

create table if not exists we_private.wallet_guards (
  wallet_id uuid primary key references we_private.wallets(id) on delete cascade,
  revision bigint not null default 1,
  opening_available boolean not null default false
);
create table if not exists we_private.wallet_adjustments (
  id uuid primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  wallet_id uuid not null references we_private.wallets(id) on delete cascade,
  kind text not null check (kind in ('opening','reconcile')),
  expected numeric(30,0) not null,
  target numeric(30,0) not null,
  amount numeric(31,0) generated always as (target-expected) stored,
  title text not null check (char_length(title) <= 150),
  created_at timestamptz not null default clock_timestamp(),
  check (kind <> 'opening' or expected = 0)
);
alter table we_private.wallet_guards enable row level security;
alter table we_private.wallet_adjustments enable row level security;
revoke all on we_private.wallet_guards, we_private.wallet_adjustments from public, anon, authenticated;
create unique index if not exists we_wallet_single_opening
  on we_private.wallet_adjustments (wallet_id) where kind='opening';
create index if not exists we_wallet_adjustment_wallet on we_private.wallet_adjustments (wallet_id);
create index if not exists we_wallet_adjustment_owner_date on we_private.wallet_adjustments (owner,created_at);

-- Это отдельная блокировка, не блокировка строки счёта. Меняем версию, чтобы при более строгой
-- изоляции старый снимок получил ошибку сериализации вместо вычисления по устаревшему балансу.
create or replace function we_private.wallet_touch(p_wallets uuid[], p_consume_opening boolean)
returns void language plpgsql set search_path = '' as $$
declare wid uuid;
begin
  for wid in select w.id from we_private.wallets w
      where w.id=any(p_wallets) and w.scope='personal' order by w.id loop
    insert into we_private.wallet_guards as g (wallet_id) values (wid)
      on conflict (wallet_id) do update set revision=g.revision+1,
        opening_available=g.opening_available and not p_consume_opening;
  end loop;
end $$;

create or replace function we_private.wallet_seed_opening() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Только счета, созданные после этого обновления: прошлое непривязанных записей неизвестно.
  if new.scope='personal' then
    insert into we_private.wallet_guards (wallet_id,opening_available)
      values (new.id,true) on conflict (wallet_id) do nothing;
  end if;
  return null;
end $$;

create or replace function we_private.wallet_balance_guard() returns trigger
language plpgsql set search_path = '' as $$
declare affected uuid[] := array[]::uuid[];
begin
  if tg_table_name='entries' then
    if tg_op <> 'INSERT' then affected := array_append(affected,old.wallet_id); end if;
    if tg_op <> 'DELETE' then affected := array_append(affected,new.wallet_id); end if;
  elsif tg_table_name='transfers' then
    if tg_op <> 'INSERT' then affected := affected || array[old.from_wallet_id,old.to_wallet_id]; end if;
    if tg_op <> 'DELETE' then affected := affected || array[new.from_wallet_id,new.to_wallet_id]; end if;
  elsif tg_table_name='wallets' then
    affected := array[new.id];
  end if;
  perform we_private.wallet_touch(affected,tg_table_name <> 'wallets');
  return null;
end $$;
revoke all on function we_private.wallet_touch(uuid[],boolean), we_private.wallet_seed_opening(),
  we_private.wallet_balance_guard() from public, anon, authenticated;

-- Срабатывают и при вызовах старых RPC: правка, привязка/отвязка, корзина/возврат, перевод, архив.
create or replace trigger we_wallet_opening_seed after insert on we_private.wallets
  for each row execute function we_private.wallet_seed_opening();
create or replace trigger we_wallet_entry_guard after insert or update or delete on we_private.entries
  for each row execute function we_private.wallet_balance_guard();
create or replace trigger we_wallet_transfer_guard after insert or update or delete on we_private.transfers
  for each row execute function we_private.wallet_balance_guard();
create or replace trigger we_wallet_archive_guard after update of archived_at on we_private.wallets
  for each row when (old.archived_at is distinct from new.archived_at)
  execute function we_private.wallet_balance_guard();

-- Одно правило расчёта для списка счетов и для проверки ожидаемого остатка.
create or replace function we_private.wallet_balance(w we_private.wallets) returns numeric
language sql stable set search_path = '' as $$
  select coalesce(sum(moves.delta),0) from (
    select (case when e.kind='income' then e.amount else -e.amount end)::numeric as delta
    from we_private.entries e where e.wallet_id=w.id and e.deleted_at is null and e.scope=w.scope
      and e.pair_id is not distinct from w.pair_id and (w.scope='shared' or e.owner=w.owner)
    union all
    select -t.amount::numeric from we_private.transfers t where t.from_wallet_id=w.id and t.scope=w.scope
      and t.pair_id is not distinct from w.pair_id and (w.scope='shared' or t.owner=w.owner)
    union all
    select t.amount::numeric from we_private.transfers t where t.to_wallet_id=w.id and t.scope=w.scope
      and t.pair_id is not distinct from w.pair_id and (w.scope='shared' or t.owner=w.owner)
    union all
    select a.amount from we_private.wallet_adjustments a
      where w.scope='personal' and a.wallet_id=w.id and a.owner=w.owner
  ) moves;
$$;

create or replace function we_private.wallet_adjustment_json(a we_private.wallet_adjustments) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id',a.id,'owner',a.owner,'wallet_id',a.wallet_id,'kind',a.kind,
    'created_at',a.created_at,'expected',a.expected::text,'target',a.target::text,'amount',a.amount::text,'title',a.title);
$$;

create or replace function we_private.wallet_adjustment_retry(
  p_id uuid,p_wallet_id uuid,p_kind text,p_expected numeric,p_target numeric,p_title text,p_me uuid
) returns jsonb language sql stable set search_path = '' as $$
  select we_private.wallet_adjustment_json(a) from we_private.wallet_adjustments a
    where a.id=p_id and a.owner=p_me and a.wallet_id=p_wallet_id and a.kind=p_kind
      and a.expected=p_expected and a.target=p_target and a.title=p_title;
$$;
revoke all on function we_private.wallet_balance(we_private.wallets),
  we_private.wallet_adjustment_json(we_private.wallet_adjustments),
  we_private.wallet_adjustment_retry(uuid,uuid,text,numeric,numeric,text,uuid)
  from public, anon, authenticated;

create or replace function public.we_wallet_adjust(
  p_id uuid,p_wallet_id uuid,p_kind text,p_expected text,p_target text,p_title text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := we_private.viewer(); w we_private.wallets; a we_private.wallet_adjustments;
  expected_value numeric; target_value numeric; actual numeric; result jsonb;
  label text := btrim(coalesce(p_title,''));
begin
  if p_id is null or p_wallet_id is null or p_kind is null or p_kind not in ('opening','reconcile') then
    raise exception 'Укажите счёт и вид корректировки' using errcode = '22023';
  end if;
  if p_expected is null or p_target is null or char_length(p_expected)>31 or char_length(p_target)>31
      or p_expected !~ '^(0|-?[1-9][0-9]{0,29})$' or p_target !~ '^(0|-?[1-9][0-9]{0,29})$' then
    raise exception 'Укажите суммы в целых копейках, не больше 30 цифр' using errcode = '22023';
  end if;
  if char_length(label)>150 then raise exception 'Подпись не должна превышать 150 знаков' using errcode = '22023'; end if;
  expected_value := p_expected::numeric;
  target_value := p_target::numeric;
  if p_kind='opening' and expected_value<>0 then
    raise exception 'Начальный остаток можно задать только с нулевого остатка' using errcode = '22023';
  end if;
  if not exists (select 1 from we_private.wallets x where x.id=p_wallet_id and x.owner=me and x.scope='personal') then
    raise exception 'Счёт недоступен для корректировки' using errcode = '42501';
  end if;
  result := we_private.wallet_adjustment_retry(p_id,p_wallet_id,p_kind,expected_value,target_value,label,me);
  if result is not null then return result; end if;

  perform we_private.wallet_touch(array[p_wallet_id],false);
  -- После отдельной блокировки читаем счёт без FOR UPDATE/SHARE: архив может уже держать
  -- строку счёта и ждать нашу блокировку. Не видимый пока архив упорядочится после корректировки.
  select x.* into w from we_private.wallets x where x.id=p_wallet_id and x.owner=me and x.scope='personal';
  result := we_private.wallet_adjustment_retry(p_id,p_wallet_id,p_kind,expected_value,target_value,label,me);
  if result is not null then return result; end if;
  if w.id is null or w.archived_at is not null then
    raise exception 'Счёт недоступен для корректировки' using errcode = '42501';
  end if;
  actual := we_private.wallet_balance(w);
  if actual <> expected_value then
    raise exception 'Остаток изменился. Обновите счёт и проверьте сумму' using errcode = 'PT409';
  end if;
  if p_kind='opening' and not exists (
    select 1 from we_private.wallet_guards g where g.wallet_id=p_wallet_id and g.opening_available
  ) then
    raise exception 'Начальный остаток доступен один раз для нового пустого счёта' using errcode = 'PT409';
  end if;
  insert into we_private.wallet_adjustments (id,owner,wallet_id,kind,expected,target,title)
    values (p_id,me,p_wallet_id,p_kind,expected_value,target_value,label)
    on conflict (id) do nothing returning * into a;
  if not found then
    raise exception 'Такой запрос корректировки уже использован или недоступен' using errcode = 'PT409';
  end if;
  update we_private.wallet_guards set opening_available=false where wallet_id=p_wallet_id;
  return we_private.wallet_adjustment_json(a);
end $$;

create or replace function public.we_wallet_adjustments() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  return (select coalesce(jsonb_agg(we_private.wallet_adjustment_json(a) order by a.created_at desc,a.id),'[]'::jsonb)
    from we_private.wallet_adjustments a
    join we_private.wallets w on w.id=a.wallet_id and w.owner=me and w.scope='personal'
    where a.owner=me);
end $$;

create or replace function public.we_wallet_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid;
begin
  select m.pair_id into pair from we_private.members m where m.user_id=me;
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id',w.id,'owner',w.owner,'scope',w.scope,'name',w.name,'kind',w.kind,
      'archived_at',w.archived_at,'balance',we_private.wallet_balance(w)::text,
      'opening_available',w.scope='personal' and w.archived_at is null and coalesce(g.opening_available,false))
    order by w.archived_at nulls first,w.name,w.id),'[]'::jsonb)
    from we_private.wallets w left join we_private.wallet_guards g on g.wallet_id=w.id
    where (w.scope='personal' and w.owner=me) or (w.scope='shared' and w.pair_id=pair));
end $$;

revoke all on function public.we_wallet_adjust(uuid,uuid,text,text,text,text), public.we_wallet_adjustments(),
  public.we_wallet_list() from public, anon, authenticated;
grant execute on function public.we_wallet_adjust(uuid,uuid,text,text,text,text), public.we_wallet_adjustments(),
  public.we_wallet_list() to authenticated;
notify pgrst, 'reload schema';
commit;
