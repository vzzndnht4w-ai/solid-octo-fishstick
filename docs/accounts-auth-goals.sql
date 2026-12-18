-- Цели в раздельных аккаунтах. Только планы, без резервов и движения денег.
begin;
do $$ begin
  if pg_catalog.to_regprocedure('we_private.viewer()') is null then raise exception 'Сначала установите SQL отдельных аккаунтов'; end if;
end $$;

create table if not exists we_private.goals (
  id uuid primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  scope text not null check (scope in ('personal','shared')),
  pair_id uuid,
  name text not null check(char_length(name) between 1 and 40 and name ~ '[^[:space:]]'),
  target bigint not null check(target between 1 and 999999999999999999),
  deadline date check(deadline between date '0001-01-01' and date '9999-12-31'),
  revision uuid not null default gen_random_uuid(),
  archived boolean not null default false,
  check((scope='personal') = (pair_id is null))
);
alter table we_private.goals enable row level security;
revoke all on we_private.goals from public, anon, authenticated;
create index if not exists we_goals_owner on we_private.goals(owner);
create index if not exists we_goals_pair on we_private.goals(pair_id) where pair_id is not null;

create or replace function public.we_goal_list() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid := we_private.viewer(); pair uuid;
begin
  select m.pair_id into pair from we_private.members m where m.user_id=me;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'owner',g.owner,'scope',g.scope,
    'name',g.name,'target',g.target::text,'deadline',g.deadline,'revision',g.revision,'archived',g.archived)
    order by g.archived, g.deadline nulls last, g.name, g.id),'[]'::jsonb) from we_private.goals g
    where (g.scope='personal' and g.owner=me) or (g.scope='shared' and g.pair_id=pair));
end $$;

-- expected=null — создание. Повтор с тем же ID/содержимым безопасен.
create or replace function public.we_goal_save(p_id uuid,p_scope text,p_name text,p_target text,p_deadline date,p_expected uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare me uuid := we_private.viewer(); pair uuid; label text := btrim(p_name); g we_private.goals%rowtype;
begin
  if p_id is null or p_scope is null or p_scope not in ('personal','shared') or label is null
     or char_length(label) not between 1 and 40 or label !~ '[^[:space:]]'
     or p_target is null or p_target !~ '^[1-9][0-9]{0,17}$'
     or p_deadline not between date '0001-01-01' and date '9999-12-31' then
    raise exception 'Проверьте название, сумму и срок цели' using errcode='22023';
  end if;
  if p_scope='shared' then
    select m.pair_id into pair from we_private.members m where m.user_id=me for share;
    if pair is null then raise exception 'Сначала создайте пару' using errcode='42501'; end if;
  end if;
  if p_expected is null then
    insert into we_private.goals(id,owner,scope,pair_id,name,target,deadline)
    values(p_id,me,p_scope,pair,label,p_target::bigint,p_deadline) on conflict(id) do nothing;
  end if;
  select * into g from we_private.goals x where x.id=p_id and x.owner=me and x.scope=p_scope
    and x.pair_id is not distinct from pair for update;
  if not found or g.archived then raise exception 'Цель недоступна для изменения' using errcode='42501'; end if;
  if (g.name,g.target,g.deadline) is not distinct from (label,p_target::bigint,p_deadline) then return p_id; end if;
  if g.revision is distinct from p_expected then raise exception 'Цель изменилась. Обновите список' using errcode='40001'; end if;
  update we_private.goals set name=label,target=p_target::bigint,deadline=p_deadline,revision=gen_random_uuid() where id=p_id;
  return p_id;
end $$;

create or replace function public.we_goal_set_archived(p_id uuid,p_archived boolean,p_expected uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare me uuid := we_private.viewer(); pair uuid; g we_private.goals%rowtype;
begin
  if p_archived is null or p_expected is null then raise exception 'Обновите список целей' using errcode='22023'; end if;
  select m.pair_id into pair from we_private.members m where m.user_id=me for share;
  select * into g from we_private.goals x where x.id=p_id and x.owner=me
    and (x.scope='personal' or (x.scope='shared' and x.pair_id=pair)) for update;
  if not found then raise exception 'Цель недоступна для изменения' using errcode='42501'; end if;
  if g.archived=p_archived then return p_id; end if;
  if g.revision<>p_expected then raise exception 'Цель изменилась. Обновите список' using errcode='40001'; end if;
  update we_private.goals set archived=p_archived,revision=gen_random_uuid() where id=p_id;
  return p_id;
end $$;
revoke all on function public.we_goal_list(), public.we_goal_save(uuid,text,text,text,date,uuid), public.we_goal_set_archived(uuid,boolean,uuid) from public, anon, authenticated;
grant execute on function public.we_goal_list(), public.we_goal_save(uuid,text,text,text,date,uuid), public.we_goal_set_archived(uuid,boolean,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
