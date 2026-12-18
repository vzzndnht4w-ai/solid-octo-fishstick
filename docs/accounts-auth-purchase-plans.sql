-- «Мы» · предложения покупок для текущей пары. После accounts-auth.sql.
-- Хранит только планы; ничего не проводит в журнале, не переносит старые данные.
begin;
do $$
begin
  if pg_catalog.to_regprocedure('we_private.viewer()') is null then
    raise exception 'Сначала установите SQL отдельных аккаунтов';
  end if;
end $$;

create table if not exists we_private.purchase_plans (
  id uuid primary key,
  pair_id uuid not null,
  author uuid not null references auth.users(id) on delete cascade,
  reviewer uuid references auth.users(id) on delete set null,
  title text not null check (char_length(title) between 1 and 80 and title ~ '[^[:space:]]'),
  amount bigint not null check (amount between 1 and 9007199254740991),
  status text not null check (status in ('draft','pending','approved','rejected','withdrawn')),
  version integer not null check (version >= 1),
  updated_at timestamptz not null default clock_timestamp(),
  check (reviewer is distinct from author and (status <> 'draft' or reviewer is null))
);
create index if not exists we_purchase_pair_recent on we_private.purchase_plans(pair_id,updated_at desc,id);
create table if not exists we_private.purchase_plan_receipts (
  plan_id uuid not null references we_private.purchase_plans(id) on delete cascade,
  request_id uuid not null,
  actor uuid references auth.users(id) on delete set null,
  fingerprint bytea not null,
  version integer not null check (version >= 1),
  primary key (plan_id,request_id)
);
alter table we_private.purchase_plans enable row level security;
alter table we_private.purchase_plan_receipts enable row level security;
revoke all on we_private.purchase_plans,we_private.purchase_plan_receipts from public, anon, authenticated;

create or replace function public.we_purchase_plan_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid; ready boolean;
begin
  select m.pair_id into pair from we_private.members m where m.user_id=me;
  select exists (select 1 from we_private.members m where m.pair_id=pair and m.user_id<>me) into ready;
  return jsonb_build_object('paired',pair is not null,'partner_ready',ready,'plans',(
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',p.id,'title',p.title,'amount',p.amount::text,'status',p.status,'version',p.version,'mine',p.author=me)
      order by p.updated_at desc,p.id),'[]'::jsonb)
    from we_private.purchase_plans p
    where p.pair_id=pair and (p.author=me or (p.reviewer=me and exists (
      select 1 from we_private.members m where m.pair_id=pair and m.user_id=p.author
    )))
  ));
end $$;

create or replace function public.we_purchase_plan_apply(
  p_id uuid,p_request uuid,p_expected integer,p_action text,p_title text,p_amount text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid; partner uuid;
  label text; minor bigint; digest bytea; next_status text;
  plan we_private.purchase_plans%rowtype; prior we_private.purchase_plan_receipts%rowtype;
begin
  if p_id is null or p_request is null or p_expected is null or p_expected not between 0 and 2147483646
    or p_action is null or p_action not in ('save','submit','approve','reject','withdraw') then
    raise exception 'Проверьте действие с покупкой' using errcode = '22023';
  end if;
  if p_action='save' then
    label := btrim(p_title);
    if label is null or char_length(label) not between 1 and 80 or label !~ '[^[:space:]]' or
      p_amount is null or p_amount !~ '^[1-9][0-9]{0,15}$' then
      raise exception 'Укажите название и положительную сумму покупки' using errcode = '22023';
    end if;
    minor := p_amount::bigint;
    if minor > 9007199254740991 then
      raise exception 'Сумма покупки слишком велика' using errcode = '22023';
    end if;
  elsif p_title is not null or p_amount is not null or p_expected=0 then
    raise exception 'Действие не может менять данные покупки' using errcode = '22023';
  end if;
  digest := pg_catalog.sha256(pg_catalog.convert_to(jsonb_build_array(p_expected,p_action,label,minor)::text,'UTF8'));

  select m.pair_id into pair from we_private.members m where m.user_id=me;
  -- Присоединение блокирует строку основателя. Сначала дождёмся её, затем прочитаем
  -- и заблокируем актуальный состав во второй команде (новый снимок READ COMMITTED).
  perform 1 from we_private.members m where m.pair_id=pair and m.seat=1 for share;
  perform 1 from we_private.members m where m.pair_id=pair order by m.seat for share;
  if not exists (select 1 from we_private.members m where m.pair_id=pair and m.user_id=me) then
    raise exception 'Сначала создайте пару или присоединитесь к ней' using errcode = '42501';
  end if;

  if p_expected=0 then
    insert into we_private.purchase_plans (id,pair_id,author,title,amount,status,version)
      values (p_id,pair,me,label,minor,'draft',1)
      on conflict (id) do nothing returning * into plan;
    if found then
      insert into we_private.purchase_plan_receipts values (p_id,p_request,me,digest,1);
      return jsonb_build_object('id',p_id,'version',1);
    end if;
  end if;

  select p.* into plan from we_private.purchase_plans p
    where p.id=p_id and p.pair_id=pair and (p.author=me or (p.reviewer=me and exists (
      select 1 from we_private.members m where m.pair_id=pair and m.user_id=p.author
    ))) for update;
  if not found or (p_action in ('approve','reject') and plan.reviewer is distinct from me)
      or (p_action not in ('approve','reject') and plan.author is distinct from me) then
    raise exception 'Покупка недоступна для этого действия' using errcode = '42501';
  end if;

  select r.* into prior from we_private.purchase_plan_receipts r where r.plan_id=p_id and r.request_id=p_request;
  if found then
    if prior.actor is distinct from me or prior.fingerprint is distinct from digest then
      raise exception 'Этот запрос уже использован для другого действия' using errcode = 'PT409';
    end if;
    return jsonb_build_object('id',p_id,'version',prior.version);
  end if;
  if plan.version<>p_expected then
    raise exception 'Покупка уже изменилась. Обновите список' using errcode = 'PT409';
  end if;

  partner := plan.reviewer;
  if p_action='save' and plan.status='draft' then
    next_status := 'draft';
  elsif p_action='submit' and plan.status='draft' then
    select m.user_id into partner from we_private.members m where m.pair_id=pair and m.user_id<>me;
    if partner is null then raise exception 'Сначала подключите партнёра' using errcode = 'PT409'; end if;
    next_status := 'pending';
  elsif p_action='approve' and plan.status='pending' then
    next_status := 'approved';
  elsif p_action='reject' and plan.status='pending' then
    next_status := 'rejected';
  elsif p_action='withdraw' and plan.status in ('draft','pending') then
    next_status := 'withdrawn';
  else
    raise exception 'Это действие уже недоступно. Обновите список' using errcode = 'PT409';
  end if;

  update we_private.purchase_plans p set status=next_status, reviewer=partner,
    title=coalesce(label,p.title), amount=coalesce(minor,p.amount), version=p.version+1, updated_at=clock_timestamp()
    where p.id=p_id returning p.version into plan.version;
  insert into we_private.purchase_plan_receipts values (p_id,p_request,me,digest,plan.version);
  return jsonb_build_object('id',p_id,'version',plan.version);
end $$;

revoke all on function public.we_purchase_plan_list(),public.we_purchase_plan_apply(uuid,uuid,integer,text,text,text)
  from public, anon, authenticated;
grant execute on function public.we_purchase_plan_list(),public.we_purchase_plan_apply(uuid,uuid,integer,text,text,text)
  to authenticated;
notify pgrst, 'reload schema';
commit;
