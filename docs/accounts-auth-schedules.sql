-- Календарь раздельных аккаунтов: только шаблоны, никаких проведённых операций.
begin;
do $$ begin
  if pg_catalog.to_regprocedure('we_private.viewer()') is null then
    raise exception 'Сначала установите SQL отдельных аккаунтов';
  end if;
end $$;

create table if not exists we_private.schedules (
  id uuid primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  scope text not null check (scope in ('personal','shared')),
  pair_id uuid,
  kind text not null check (kind in ('income','expense')),
  title text not null check (char_length(title) between 1 and 80 and title ~ '[^[:space:]]'),
  amount bigint not null check (amount between 1 and 999999999999999999),
  start_date date not null check (start_date between date '0001-01-01' and date '9999-12-31'),
  cadence text not null check (cadence in ('once','monthly')),
  subscription boolean not null default false,
  paused boolean not null default false,
  revision uuid not null default gen_random_uuid(),
  check ((scope='personal') = (pair_id is null)),
  check (cadence='once' or extract(day from start_date)<=28),
  check (not subscription or (kind='expense' and cadence='monthly'))
);
alter table we_private.schedules enable row level security;
revoke all on we_private.schedules from public, anon, authenticated;
create index if not exists we_schedule_owner on we_private.schedules(owner);
create index if not exists we_schedule_pair on we_private.schedules(pair_id) where pair_id is not null;

create or replace function public.we_schedule_list() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid := we_private.viewer(); pair uuid;
begin
  select m.pair_id into pair from we_private.members m where m.user_id=me;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'owner',s.owner,'scope',s.scope,
    'kind',s.kind,'title',s.title,'amount',s.amount::text,'start_date',s.start_date,
    'cadence',s.cadence,'subscription',s.subscription,'paused',s.paused,'revision',s.revision)
    order by s.start_date,s.title,s.id),'[]'::jsonb) from we_private.schedules s
    where (s.scope='personal' and s.owner=me) or (s.scope='shared' and s.pair_id=pair));
end $$;

create or replace function public.we_schedule_save(p_id uuid,p_scope text,p_kind text,p_title text,p_amount text,
  p_start date,p_cadence text,p_subscription boolean,p_expected uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare me uuid := we_private.viewer(); pair uuid; label text := btrim(p_title); s we_private.schedules%rowtype;
begin
  if p_id is null or p_scope is null or p_scope not in ('personal','shared')
     or p_kind is null or p_kind not in ('income','expense') or label is null
     or char_length(label) not between 1 and 80 or label !~ '[^[:space:]]'
     or p_amount is null or p_amount !~ '^[1-9][0-9]{0,17}$'
     or p_start is null or p_start not between date '0001-01-01' and date '9999-12-31'
     or p_cadence is null or p_cadence not in ('once','monthly') or p_subscription is null
     or (p_cadence='monthly' and extract(day from p_start)>28)
     or (p_subscription and (p_kind<>'expense' or p_cadence<>'monthly')) then
    raise exception 'Проверьте название, сумму, дату и периодичность' using errcode='22023';
  end if;
  if p_scope='shared' then
    select m.pair_id into pair from we_private.members m where m.user_id=me for share;
    if pair is null then raise exception 'Сначала создайте пару' using errcode='42501'; end if;
  end if;
  if p_expected is null then
    insert into we_private.schedules(id,owner,scope,pair_id,kind,title,amount,start_date,cadence,subscription)
    values(p_id,me,p_scope,pair,p_kind,label,p_amount::bigint,p_start,p_cadence,p_subscription)
    on conflict(id) do nothing;
  end if;
  select * into s from we_private.schedules q where q.id=p_id and q.owner=me and q.scope=p_scope
    and q.pair_id is not distinct from pair for update;
  if not found then raise exception 'План недоступен для изменения' using errcode='42501'; end if;
  if (s.kind,s.title,s.amount,s.start_date,s.cadence,s.subscription) is not distinct from
     (p_kind,label,p_amount::bigint,p_start,p_cadence,p_subscription) then return p_id; end if;
  if s.revision is distinct from p_expected then
    raise exception 'План изменился. Обновите календарь' using errcode='PT409';
  end if;
  update we_private.schedules set kind=p_kind,title=label,amount=p_amount::bigint,start_date=p_start,
    cadence=p_cadence,subscription=p_subscription,revision=gen_random_uuid() where id=p_id;
  return p_id;
end $$;

create or replace function public.we_schedule_set_paused(p_id uuid,p_paused boolean,p_expected uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare me uuid := we_private.viewer(); pair uuid; s we_private.schedules%rowtype;
begin
  if p_id is null or p_paused is null or p_expected is null then
    raise exception 'Обновите календарь' using errcode='22023';
  end if;
  select m.pair_id into pair from we_private.members m where m.user_id=me for share;
  select * into s from we_private.schedules q where q.id=p_id and q.owner=me
    and (q.scope='personal' or (q.scope='shared' and q.pair_id=pair)) for update;
  if not found then raise exception 'План недоступен для изменения' using errcode='42501'; end if;
  if s.paused=p_paused then return p_id; end if;
  if s.revision<>p_expected then raise exception 'План изменился. Обновите календарь' using errcode='PT409'; end if;
  update we_private.schedules set paused=p_paused,revision=gen_random_uuid() where id=p_id;
  return p_id;
end $$;

revoke all on function public.we_schedule_list(),public.we_schedule_save(uuid,text,text,text,text,date,text,boolean,uuid),
  public.we_schedule_set_paused(uuid,boolean,uuid) from public, anon, authenticated;
grant execute on function public.we_schedule_list(),public.we_schedule_save(uuid,text,text,text,text,date,text,boolean,uuid),
  public.we_schedule_set_paused(uuid,boolean,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
