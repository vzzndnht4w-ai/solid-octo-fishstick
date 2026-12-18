-- «Финансовое свидание»: парная повестка и записки; не читает и не меняет журнал.
begin;
do $$ begin
  if pg_catalog.to_regprocedure('we_private.viewer()') is null then
    raise exception 'Сначала установите SQL отдельных аккаунтов';
  end if;
end $$;

-- Incarnation even when a seat later returns to the same person. Changing an invitation
-- does not change it. Old appointments are never carried to a replacement of either seat.
alter table we_private.members
  add column if not exists financial_date_binding uuid not null default pg_catalog.gen_random_uuid();
create or replace function we_private.rotate_financial_date_binding() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.user_id,new.pair_id,new.seat) is distinct from (old.user_id,old.pair_id,old.seat) then
    new.financial_date_binding := pg_catalog.gen_random_uuid();
  end if;
  return new;
end $$;
drop trigger if exists rotate_financial_date_binding on we_private.members;
create trigger rotate_financial_date_binding before update of user_id,pair_id,seat on we_private.members
for each row execute function we_private.rotate_financial_date_binding();

create table if not exists we_private.financial_dates (
  id uuid primary key,
  pair_version text not null check(pair_version ~ '^[0-9a-f]{64}$'),
  owner uuid not null references auth.users(id) on delete cascade,
  meeting_date date not null check(meeting_date between date '0001-01-01' and date '9999-12-31'),
  meeting_time text not null check(meeting_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  agenda text not null check(char_length(agenda)<=600),
  cancelled boolean not null default false,
  revision uuid not null default pg_catalog.gen_random_uuid()
);
create index if not exists we_financial_date_scope_order
  on we_private.financial_dates(pair_version,meeting_date desc,meeting_time desc,id);
create table if not exists we_private.financial_date_notes (
  meeting_id uuid not null references we_private.financial_dates(id) on delete cascade,
  author uuid not null references auth.users(id) on delete cascade,
  answer text not null check(char_length(answer)<=600),
  thanks text not null check(char_length(thanks)<=600),
  revision uuid not null default pg_catalog.gen_random_uuid(),
  primary key(meeting_id,author),
  check(answer ~ '[^[:space:]]' or thanks ~ '[^[:space:]]')
);
alter table we_private.financial_dates enable row level security;
alter table we_private.financial_date_notes enable row level security;
revoke all on we_private.financial_dates,we_private.financial_date_notes from public,anon,authenticated;

-- Lock both current seats in the same order. No client-provided pair ID is authoritative.
-- A read or write cannot race past the replacement of either seat.
create or replace function we_private.financial_date_binding(p_actor uuid) returns text
language plpgsql security invoker set search_path = '' as $$
declare m we_private.members%rowtype; owner_present boolean := false;
  pair uuid; seat_one uuid; seat_two uuid;
begin
  for m in
    select s.* from we_private.members s
    where s.pair_id=(select own.pair_id from we_private.members own where own.user_id=p_actor)
    order by s.seat for share
  loop
    pair := m.pair_id;
    owner_present := owner_present or m.user_id=p_actor;
    if m.seat=1 then seat_one := m.financial_date_binding; else seat_two := m.financial_date_binding; end if;
  end loop;
  if not owner_present or seat_one is null or seat_two is null then return null; end if;
  return pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pair::text||':'||seat_one::text||':'||seat_two::text,'UTF8')),'hex');
end $$;

-- Privileged routines live only in the non-exposed schema. Each starts with the
-- confirmed viewer check and derives scope before looking up a meeting by UUID.
create or replace function we_private.financial_date_list() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair_token text := we_private.financial_date_binding(me);
begin
  if pair_token is null then return jsonb_build_object('pair_version',null,'meetings','[]'::jsonb); end if;
  return jsonb_build_object('pair_version',pair_token,'meetings',(
    select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'own',d.owner=me,'date',d.meeting_date,
      'time',d.meeting_time,'agenda',d.agenda,'cancelled',d.cancelled,'revision',d.revision,
      'mine',case when mine.meeting_id is not null then
        jsonb_build_object('answer',mine.answer,'thanks',mine.thanks,'revision',mine.revision) end,
      'partner_ready',partner.meeting_id is not null,
      'partner',case when mine.meeting_id is not null and partner.meeting_id is not null then
        jsonb_build_object('answer',partner.answer,'thanks',partner.thanks) end)
      order by d.meeting_date desc,d.meeting_time desc,d.id),'[]'::jsonb)
    from (
      select * from we_private.financial_dates where pair_version=pair_token
      order by meeting_date desc,meeting_time desc,id limit 20
    ) d
    left join we_private.financial_date_notes mine on mine.meeting_id=d.id and mine.author=me
    left join we_private.financial_date_notes partner on partner.meeting_id=d.id and partner.author<>me
  ));
end $$;

create or replace function we_private.financial_date_save(
  p_id uuid,p_pair_version text,p_date date,p_time text,p_agenda text,p_expected uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair_token text := we_private.financial_date_binding(me);
  d we_private.financial_dates%rowtype; agenda_text text := pg_catalog.btrim(p_agenda);
begin
  if pair_token is null or pair_token is distinct from p_pair_version then
    raise exception 'Пара изменилась. Откройте раздел заново.' using errcode='42501';
  end if;
  if p_id is null or p_date is null or p_date not between date '0001-01-01' and date '9999-12-31'
     or p_time is null or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or agenda_text is null or char_length(agenda_text)>600 then
    raise exception 'Проверьте дату, время и повестку.' using errcode='22023';
  end if;
  if p_expected is null then
    insert into we_private.financial_dates(id,pair_version,owner,meeting_date,meeting_time,agenda)
      values(p_id,pair_token,me,p_date,p_time,agenda_text) on conflict(id) do nothing;
  end if;
  select * into d from we_private.financial_dates s
    where s.id=p_id and s.pair_version=pair_token and s.owner=me for update;
  if not found or d.cancelled then raise exception 'Встреча недоступна для изменения.' using errcode='42501'; end if;
  if (d.meeting_date,d.meeting_time,d.agenda) is not distinct from (p_date,p_time,agenda_text) then return p_id; end if;
  if d.revision is distinct from p_expected then
    raise exception 'Встреча изменилась. Обновите список перед правкой.' using errcode='PT409';
  end if;
  update we_private.financial_dates set meeting_date=p_date,meeting_time=p_time,agenda=agenda_text,
    revision=pg_catalog.gen_random_uuid() where id=p_id;
  return p_id;
end $$;

create or replace function we_private.financial_date_note(
  p_id uuid,p_pair_version text,p_answer text,p_thanks text,p_expected uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair_token text := we_private.financial_date_binding(me);
  d we_private.financial_dates%rowtype; n we_private.financial_date_notes%rowtype;
  answer_text text := pg_catalog.btrim(p_answer); thanks_text text := pg_catalog.btrim(p_thanks);
begin
  if pair_token is null or pair_token is distinct from p_pair_version then
    raise exception 'Пара изменилась. Откройте раздел заново.' using errcode='42501';
  end if;
  if p_id is null or answer_text is null or thanks_text is null or char_length(answer_text)>600
     or char_length(thanks_text)>600 or (answer_text !~ '[^[:space:]]' and thanks_text !~ '[^[:space:]]') then
    raise exception 'Напишите ответ или записку до 600 символов.' using errcode='22023';
  end if;
  select * into d from we_private.financial_dates s where s.id=p_id and s.pair_version=pair_token for share;
  if not found or d.cancelled then raise exception 'Встреча недоступна для заметок.' using errcode='42501'; end if;
  if p_expected is null then
    insert into we_private.financial_date_notes(meeting_id,author,answer,thanks)
      values(p_id,me,answer_text,thanks_text) on conflict(meeting_id,author) do nothing;
  end if;
  select * into n from we_private.financial_date_notes q where q.meeting_id=p_id and q.author=me for update;
  if not found then raise exception 'Откройте заметки заново.' using errcode='PT409'; end if;
  if (n.answer,n.thanks) is not distinct from (answer_text,thanks_text) then return p_id; end if;
  if n.revision is distinct from p_expected then
    raise exception 'Заметки изменились. Обновите список перед правкой.' using errcode='PT409';
  end if;
  update we_private.financial_date_notes set answer=answer_text,thanks=thanks_text,revision=pg_catalog.gen_random_uuid()
    where meeting_id=p_id and author=me;
  return p_id;
end $$;

create or replace function we_private.financial_date_cancel(p_id uuid,p_pair_version text,p_expected uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair_token text := we_private.financial_date_binding(me);
  d we_private.financial_dates%rowtype;
begin
  if pair_token is null or pair_token is distinct from p_pair_version then
    raise exception 'Пара изменилась. Откройте раздел заново.' using errcode='42501';
  end if;
  select * into d from we_private.financial_dates s
    where s.id=p_id and s.pair_version=pair_token and s.owner=me for update;
  if not found then raise exception 'Отменить встречу может её создатель.' using errcode='42501'; end if;
  if d.cancelled then return p_id; end if;
  if p_expected is null or d.revision<>p_expected then
    raise exception 'Встреча изменилась. Обновите список перед отменой.' using errcode='PT409';
  end if;
  update we_private.financial_dates set cancelled=true,revision=pg_catalog.gen_random_uuid() where id=p_id;
  return p_id;
end $$;

-- Static invoker bridges bind the private function before caller lookup. The private
-- schema retains no USAGE for client roles; only these exact routines get EXECUTE.
create or replace function public.we_financial_date_list() returns jsonb
language sql security invoker set search_path = ''
return we_private.financial_date_list();
create or replace function public.we_financial_date_save(p_id uuid,p_pair_version text,p_date date,p_time text,p_agenda text,p_expected uuid)
returns uuid language sql security invoker set search_path = ''
return we_private.financial_date_save(p_id,p_pair_version,p_date,p_time,p_agenda,p_expected);
create or replace function public.we_financial_date_note(p_id uuid,p_pair_version text,p_answer text,p_thanks text,p_expected uuid)
returns uuid language sql security invoker set search_path = ''
return we_private.financial_date_note(p_id,p_pair_version,p_answer,p_thanks,p_expected);
create or replace function public.we_financial_date_cancel(p_id uuid,p_pair_version text,p_expected uuid)
returns uuid language sql security invoker set search_path = ''
return we_private.financial_date_cancel(p_id,p_pair_version,p_expected);

revoke all on function we_private.rotate_financial_date_binding(),we_private.financial_date_binding(uuid) from public,anon,authenticated;
revoke all on function we_private.financial_date_list(),we_private.financial_date_save(uuid,text,date,text,text,uuid),
  we_private.financial_date_note(uuid,text,text,text,uuid),we_private.financial_date_cancel(uuid,text,uuid),
  public.we_financial_date_list(),public.we_financial_date_save(uuid,text,date,text,text,uuid),
  public.we_financial_date_note(uuid,text,text,text,uuid),public.we_financial_date_cancel(uuid,text,uuid) from public,anon,authenticated;
grant execute on function we_private.financial_date_list(),we_private.financial_date_save(uuid,text,date,text,text,uuid),
  we_private.financial_date_note(uuid,text,text,text,uuid),we_private.financial_date_cancel(uuid,text,uuid),
  public.we_financial_date_list(),public.we_financial_date_save(uuid,text,date,text,text,uuid),
  public.we_financial_date_note(uuid,text,text,text,uuid),public.we_financial_date_cancel(uuid,text,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
