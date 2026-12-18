-- «Мы» · возможности клиента отдельных аккаунтов. После исходного accounts-auth.sql.
-- Независимый немутирующий RPC: его можно установить до или после отдельных модулей.
begin;
create or replace function public.we_client_features() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare available jsonb;
begin
  perform we_private.viewer();
  with required(feature, signature) as (values
    ('wallets','public.we_wallet_list()'),
    ('wallets','public.we_wallet_save(uuid,text,text,text)'),
    ('wallets','public.we_wallet_set_archived(uuid,boolean)'),
    ('wallets','public.we_entry_save_with_wallet(uuid,date,bigint,text,text,text,uuid)'),
    ('transfers','public.we_transfer_list()'),
    ('transfers','public.we_transfer_create(uuid,date,bigint,text,uuid,uuid)'),
    ('adjustments','public.we_wallet_adjustments()'),
    ('adjustments','public.we_wallet_adjust(uuid,uuid,text,text,text,text)'),
    ('categories','public.we_category_list()'),
    ('categories','public.we_category_save(uuid,text,text,text)'),
    ('categories','public.we_category_set_archived(uuid,boolean)'),
    ('categories','public.we_entry_save_with_category(uuid,date,bigint,text,text,text,uuid,uuid)'),
    ('budgets','public.we_budget_list(text)'),
    ('budgets','public.we_budget_save(uuid,text,text,text)'),
    ('goals','public.we_goal_list()'),
    ('goals','public.we_goal_save(uuid,text,text,text,date,uuid)'),
    ('goals','public.we_goal_set_archived(uuid,boolean,uuid)'),
    ('schedules','public.we_schedule_list()'),
    ('schedules','public.we_schedule_save(uuid,text,text,text,text,date,text,boolean,uuid)'),
    ('schedules','public.we_schedule_set_paused(uuid,boolean,uuid)'),
    ('purchase_plans','public.we_purchase_plan_list()'),
    ('purchase_plans','public.we_purchase_plan_apply(uuid,uuid,integer,text,text,text)'),
    ('financial-date','public.we_financial_date_list()'),
    ('financial-date','public.we_financial_date_save(uuid,text,date,text,text,uuid)'),
    ('financial-date','public.we_financial_date_note(uuid,text,text,text,uuid)'),
    ('financial-date','public.we_financial_date_cancel(uuid,text,uuid)'),
    ('challenges','public.we_challenge_list()'),
    ('challenges','public.we_challenge_create(uuid,text,text)'),
    ('challenges','public.we_challenge_mark(uuid,date,text)')
  ), ready as (
    select feature, bool_and(coalesce(pg_catalog.has_function_privilege(
      'authenticated',pg_catalog.to_regprocedure(signature)::oid,'EXECUTE'),false)) as enabled
    from required group by feature
  )
  select jsonb_object_agg(feature,enabled) into available from ready;
  return jsonb_build_object(
    'wallets', available->'wallets',
    'transfers', (available->>'wallets')::boolean and (available->>'transfers')::boolean,
    'adjustments', (available->>'wallets')::boolean and (available->>'adjustments')::boolean,
    'categories', (available->>'wallets')::boolean and (available->>'categories')::boolean,
    'budgets', (available->>'wallets')::boolean and (available->>'categories')::boolean and (available->>'budgets')::boolean,
    'goals', available->'goals',
    'schedules', available->'schedules',
    'purchase_plans', available->'purchase_plans',
    'financial-date', available->'financial-date',
    'challenges', available->'challenges'
  );
end $$;
revoke all on function public.we_client_features() from public, anon, authenticated;
grant execute on function public.we_client_features() to authenticated;
notify pgrst, 'reload schema';
commit;
