-- Челленджи двух подтверждённых участников. Ни одна функция не читает и не пишет деньги.
begin;
do $$ begin
  if pg_catalog.to_regprocedure('we_private.viewer()') is null then raise exception 'Сначала установите SQL отдельных аккаунтов'; end if;
end $$;

create table if not exists we_private.habit_challenges (
  id uuid primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  pair_id uuid not null,
  roster text not null check (roster ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('cafe','impulse','nocash','weekend')),
  start_date date not null,
  end_date date generated always as (start_date + case when kind='weekend' then 27 else 6 end) stored,
  unique (pair_id,roster,kind,start_date)
);
create table if not exists we_private.habit_marks (
  challenge_id uuid not null references we_private.habit_challenges(id) on delete cascade,
  actor uuid not null references auth.users(id) on delete cascade,
  day date not null,
  primary key (challenge_id,actor,day)
);
alter table we_private.habit_challenges enable row level security;
alter table we_private.habit_marks enable row level security;
revoke all on we_private.habit_challenges,we_private.habit_marks from public,anon,authenticated;

-- Фиксированный состав обоих мест; новый партнёр не получает историю прежнего состава.
create or replace function we_private.habit_pair(p_me uuid)
returns table(pair_id uuid,roster text) language sql stable set search_path='' as $$
  select l.pair_id,encode(sha256(convert_to(l.pair_id::text||':'||l.user_id::text||':'||r.user_id::text,'UTF8')),'hex')
    from we_private.members l join we_private.members r on r.pair_id=l.pair_id
    where l.seat=1 and r.seat=2 and p_me in (l.user_id,r.user_id);
$$;
create or replace function we_private.habit_lock_pair(p_me uuid)
returns table(pair_id uuid,roster text) language plpgsql set search_path='' as $$
declare pid uuid;
begin
  select m.pair_id into pid from we_private.members m where m.user_id=p_me;
  perform 1 from we_private.members m where m.pair_id=pid order by m.seat for share;
  return query select p.pair_id,p.roster from we_private.habit_pair(p_me) p where p.pair_id=pid;
end $$;
revoke all on function we_private.habit_pair(uuid),we_private.habit_lock_pair(uuid) from public,anon,authenticated;

create or replace function public.we_challenge_list() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid := we_private.viewer(); p record; utc_day date := (statement_timestamp() at time zone 'UTC')::date;
begin
  select * into p from we_private.habit_pair(me);
  return jsonb_build_object('day',utc_day,'roster',p.roster,'challenges',(
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',c.id,'kind',c.kind,'start_date',c.start_date,'end_date',c.end_date,
      'created_by_me',c.owner=me,'days',(
        select coalesce(jsonb_agg(jsonb_build_object('day',m.day,'mine',m.mine,'partner',m.partner)
          order by m.day),'[]'::jsonb) from (
            select t.day,bool_or(t.actor=me) as mine,bool_or(t.actor<>me) as partner
            from we_private.habit_marks t where t.challenge_id=c.id group by t.day
          ) m
      )
    ) order by c.start_date desc,c.kind,c.id),'[]'::jsonb)
    from we_private.habit_challenges c
    where c.pair_id=p.pair_id and c.roster=p.roster and c.end_date>=utc_day-90));
end $$;

create or replace function public.we_challenge_create(p_id uuid,p_kind text,p_roster text) returns uuid
language plpgsql security definer set search_path='' as $$
declare me uuid := we_private.viewer(); p record; found_id uuid; utc_day date := (statement_timestamp() at time zone 'UTC')::date;
begin
  if p_id is null or p_kind is null or p_kind not in ('cafe','impulse','nocash','weekend') then
    raise exception 'Выберите привычку' using errcode='22023';
  end if;
  select * into p from we_private.habit_lock_pair(me);
  if p.pair_id is null or p.roster is distinct from p_roster then
    raise exception 'Состав пары не подтверждён. Обновите челленджи' using errcode='42501';
  end if;
  insert into we_private.habit_challenges(id,owner,pair_id,roster,kind,start_date)
  values(p_id,me,p.pair_id,p.roster,p_kind,utc_day) on conflict do nothing returning id into found_id;
  if found_id is not null then return found_id; end if;
  select c.id into found_id from we_private.habit_challenges c
  where c.id=p_id and c.owner=me and c.pair_id=p.pair_id and c.roster=p.roster and c.kind=p_kind;
  if found_id is not null then return found_id; end if;
  raise exception 'Этот запрос уже использован или такой челлендж уже создан сегодня. Обновите список' using errcode='PT409';
end $$;

create or replace function public.we_challenge_mark(p_id uuid,p_day date,p_roster text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid := we_private.viewer(); p record; c we_private.habit_challenges; utc_day date := (statement_timestamp() at time zone 'UTC')::date;
begin
  select * into p from we_private.habit_lock_pair(me);
  if p.pair_id is null or p.roster is distinct from p_roster then
    raise exception 'Состав пары не подтверждён. Обновите челленджи' using errcode='42501';
  end if;
  select * into c from we_private.habit_challenges q where q.id=p_id and q.pair_id=p.pair_id and q.roster=p.roster;
  if not found then raise exception 'Челлендж недоступен' using errcode='42501'; end if;
  -- Точный повтор принятой отметки разрешён после полуночи для того же участника.
  if not exists (select 1 from we_private.habit_marks t where t.challenge_id=p_id and t.actor=me and t.day=p_day) then
    if p_day is distinct from utc_day or p_day<c.start_date or p_day>c.end_date
       or (c.kind='weekend' and extract(isodow from p_day)<6) then
      raise exception 'Новая отметка доступна только сегодня, в подходящий день челленджа по UTC' using errcode='22023';
    end if;
    insert into we_private.habit_marks(challenge_id,actor,day) values(p_id,me,p_day) on conflict do nothing;
  end if;
  return jsonb_build_object('id',p_id,'day',p_day);
end $$;

revoke all on function public.we_challenge_list(),public.we_challenge_create(uuid,text,text),
  public.we_challenge_mark(uuid,date,text) from public,anon,authenticated;
grant execute on function public.we_challenge_list(),public.we_challenge_create(uuid,text,text),
  public.we_challenge_mark(uuid,date,text) to authenticated;
notify pgrst, 'reload schema';
commit;
