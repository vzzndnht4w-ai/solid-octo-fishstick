-- «Мы» · серверная корзина отдельных аккаунтов. Выполните после accounts-auth.sql.
-- Скрипт не удаляет и не переносит строки. Срок восстановления: 30 × 24 часа.
begin;
do $$
begin
  if pg_catalog.to_regclass('we_private.wallets') is not null then
    raise exception 'Счета уже установлены. Не запускайте исходную настройку корзины повторно';
  end if;
end $$;

alter table we_private.entries add column if not exists deleted_at timestamptz;
create index if not exists we_owner_trash
  on we_private.entries (owner, deleted_at desc, id) where deleted_at is not null;

create or replace function public.we_entry_to_trash(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); trashed_at timestamptz;
begin
  -- Идемпотентный повтор не обновляет срок; сохранение и восстановление ждут тот же замок строки.
  select e.deleted_at into trashed_at from we_private.entries e
    where e.id = p_id and e.owner = me for update;
  if not found then raise exception 'Запись недоступна' using errcode = '42501'; end if;
  if trashed_at is null then
    update we_private.entries set deleted_at = clock_timestamp() where id = p_id and owner = me;
  end if;
  return jsonb_build_object('id', p_id);
end $$;

-- Только для старых открытых вкладок. После обновления этот RPC тоже не удаляет записи физически.
create or replace function public.we_entry_delete(p_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$
  select public.we_entry_to_trash(p_id);
$$;

create or replace function public.we_entry_trash() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  return (select coalesce(jsonb_agg(
    jsonb_build_object('id',e.id,'owner',e.owner,'date',e.date,'amount',e.amount,
      'kind',e.kind,'title',e.title,'scope',e.scope,'deleted_at',e.deleted_at,
      'expires_at', e.deleted_at + interval '720 hours') order by e.deleted_at desc, e.id), '[]'::jsonb)
    from we_private.entries e
    where e.owner = me and e.deleted_at > statement_timestamp() - interval '720 hours');
end $$;

create or replace function public.we_entry_restore(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); trashed_at timestamptz; original_pair uuid;
begin
  select e.deleted_at, e.pair_id into trashed_at, original_pair from we_private.entries e
    where e.id = p_id and e.owner = me for update;
  if not found then raise exception 'Запись недоступна для восстановления' using errcode = '42501'; end if;
  if trashed_at is not null then
    if trashed_at <= clock_timestamp() - interval '720 hours' then
      raise exception 'Срок восстановления этой записи истёк' using errcode = '42501';
    end if;
    if original_pair is not null and not exists (
      select 1 from we_private.members m where m.user_id = me and m.pair_id = original_pair
    ) then
      raise exception 'Не удалось восстановить общую запись: исходная пара недоступна' using errcode = '42501';
    end if;
    update we_private.entries set deleted_at = null where id = p_id and owner = me;
  end if;
  return jsonb_build_object('id', p_id);
end $$;

create or replace function public.we_entry_save(
  p_id uuid, p_date date, p_amount bigint, p_kind text, p_title text, p_scope text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := we_private.viewer(); pair uuid; result jsonb;
begin
  if p_scope = 'shared' then
    select pair_id into pair from we_private.members where user_id = me;
    if pair is null then raise exception 'Сначала создайте пару или присоединитесь к ней'; end if;
  end if;
  insert into we_private.entries as e (id, owner, pair_id, date, amount, kind, title, scope)
    values (coalesce(p_id,gen_random_uuid()), me, pair, p_date, p_amount, p_kind, btrim(p_title), p_scope)
    on conflict (id) do update set pair_id = excluded.pair_id, date = excluded.date,
      amount = excluded.amount, kind = excluded.kind, title = excluded.title, scope = excluded.scope
    where e.owner = me and e.deleted_at is null
    returning jsonb_build_object('id',e.id,'owner',e.owner,'date',e.date,'amount',e.amount,
      'kind',e.kind,'title',e.title,'scope',e.scope) into result;
  if result is null then
    raise exception 'Изменять запись может только автор, пока запись не в корзине' using errcode = '42501';
  end if;
  return result;
end $$;

create or replace function public.we_entry_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := we_private.viewer();
begin
  return (select coalesce(jsonb_agg(
    jsonb_build_object('id',e.id,'owner',e.owner,'date',e.date,'amount',e.amount,
      'kind',e.kind,'title',e.title,'scope',e.scope) order by e.date desc, e.id), '[]'::jsonb)
    from we_private.entries e where e.deleted_at is null and (
      e.owner = me or (e.scope = 'shared' and e.pair_id =
        (select m.pair_id from we_private.members m where m.user_id = me))
    ));
end $$;

revoke all on function public.we_entry_to_trash(uuid), public.we_entry_delete(uuid),
  public.we_entry_trash(), public.we_entry_restore(uuid),
  public.we_entry_save(uuid,date,bigint,text,text,text), public.we_entry_list()
  from public, anon, authenticated;
grant execute on function public.we_entry_to_trash(uuid), public.we_entry_delete(uuid),
  public.we_entry_trash(), public.we_entry_restore(uuid),
  public.we_entry_save(uuid,date,bigint,text,text,text), public.we_entry_list() to authenticated;
notify pgrst, 'reload schema';
commit;
