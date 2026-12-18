-- «Мы» · месячные лимиты расходов раздельного журнала. После accounts-auth-categories.sql.
-- Пустая таблица при установке: прежние лимиты и категории не копируются.
begin;
do $$
begin
  if pg_catalog.to_regclass('we_private.categories') is null then
    raise exception 'Сначала установите SQL категорий';
  end if;
end $$;

-- Область и неизменный автор определяются самой категорией, а не данными клиента.
create table if not exists we_private.budgets (
  category_id uuid not null references we_private.categories(id) on delete cascade,
  month_start date not null check (month_start between date '0001-01-01' and date '9999-12-01'
    and extract(day from month_start) = 1),
  limit_amount bigint not null check (limit_amount between 1 and 9007199254740991),
  primary key (category_id,month_start)
);
alter table we_private.budgets enable row level security;
revoke all on we_private.budgets from public, anon, authenticated;

create index if not exists we_budget_entries_month on we_private.entries(category_id,date)
  where category_id is not null and kind='expense' and deleted_at is null;

create or replace function we_private.budget_month(p_month text) returns date
language plpgsql immutable set search_path = '' as $$
begin
  if p_month is null or p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' or left(p_month,4) = '0000' then
    raise exception 'Выберите месяц в формате ГГГГ-ММ' using errcode = '22023';
  end if;
  return pg_catalog.make_date(left(p_month,4)::int,right(p_month,2)::int,1);
end $$;
revoke all on function we_private.budget_month(text) from public, anon, authenticated;

create or replace function public.we_budget_list(p_month text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid; start_day date := we_private.budget_month(p_month);
  end_day date := (start_day + interval '1 month')::date;
begin
  select m.pair_id into pair from we_private.members m where m.user_id=me;
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'category_id',c.id,'owner',c.owner,'scope',c.scope,'name',c.name,'archived_at',c.archived_at,
      'limit_amount',b.limit_amount::text,'spent_amount',spent.amount::text)
    order by c.archived_at nulls first,c.name,c.id),'[]'::jsonb)
    from we_private.categories c
    left join we_private.budgets b on b.category_id=c.id and b.month_start=start_day
    cross join lateral (
      select coalesce(pg_catalog.sum(e.amount),0) as amount
      from we_private.entries e
      where e.category_id=c.id and e.kind='expense' and e.deleted_at is null
        and e.date >= start_day and e.date < end_day
        and e.scope=c.scope
        and ((c.scope='personal' and e.owner=c.owner and e.pair_id is null)
          or (c.scope='shared' and e.pair_id=c.pair_id))
    ) spent
    where c.kind='expense' and ((c.scope='personal' and c.owner=me) or (c.scope='shared' and c.pair_id=pair))
      and (c.archived_at is null or b.limit_amount is not null or spent.amount > 0));
end $$;

create or replace function public.we_budget_save(p_category_id uuid,p_month text,p_limit text,p_expected text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid; start_day date := we_private.budget_month(p_month);
  amount bigint; expected bigint; saved bigint;
begin
  if p_limit is null or p_limit !~ '^[1-9][0-9]{0,15}$' or
      (p_expected is not null and p_expected !~ '^[1-9][0-9]{0,15}$') then
    raise exception 'Введите положительный лимит в целых копейках' using errcode = '22023';
  end if;
  amount := p_limit::bigint; expected := p_expected::bigint;
  if amount > 9007199254740991 or expected > 9007199254740991 then
    raise exception 'Лимит слишком велик' using errcode = '22023';
  end if;

  select m.pair_id into pair from we_private.members m where m.user_id=me for share;
  -- Не создаём и не меняем лимиты после архивирования. Запись берёт ту же блокировку категории.
  perform 1 from we_private.categories c
    where c.id=p_category_id and c.owner=me and c.kind='expense' and c.archived_at is null
      and (c.scope='personal' or (c.scope='shared' and c.pair_id=pair))
    for share;
  if not found then raise exception 'Лимит может изменить только автор активной расходной категории' using errcode = '42501'; end if;

  -- Изменение с другого устройства не затирается. Точный повтор уже записанного значения безопасен.
  if expected is null then
    insert into we_private.budgets as b (category_id,month_start,limit_amount)
      values (p_category_id,start_day,amount)
      on conflict (category_id,month_start) do update set limit_amount=excluded.limit_amount
      where b.limit_amount=excluded.limit_amount
      returning b.limit_amount into saved;
  else
    update we_private.budgets b set limit_amount=amount
      where b.category_id=p_category_id and b.month_start=start_day
        and b.limit_amount in (expected,amount)
      returning b.limit_amount into saved;
  end if;
  if saved is null then
    raise exception 'Лимит уже изменился. Обновите список и проверьте сумму' using errcode = 'PT409';
  end if;
  return jsonb_build_object('category_id',p_category_id,'limit_amount',saved::text);
end $$;

revoke all on function public.we_budget_list(text), public.we_budget_save(uuid,text,text,text)
  from public, anon, authenticated;
grant execute on function public.we_budget_list(text), public.we_budget_save(uuid,text,text,text) to authenticated;
commit;
