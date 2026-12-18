// Отдельный тест на локальном PostgreSQL в памяти. Запуск из корня проекта
// npm ci --ignore-scripts
// npm run test:db
// Данные auth.users и auth.uid() изолированы от настоящего Supabase.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite();
const sql = readFileSync(new URL('../docs/accounts-auth.sql', import.meta.url),'utf8');
const upgrade = readFileSync(new URL('../docs/accounts-auth-phone.sql', import.meta.url),'utf8');
await db.exec(`create role authenticated; create role anon; create schema auth;
create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz,
  phone text, phone_confirmed_at timestamptz, is_anonymous boolean not null default false);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
insert into auth.users (id,email,email_confirmed_at)
  select ('00000000-0000-0000-0000-00000000000'||i)::uuid, 'test'||i||'@example.test', case when i<5 then now() end from generate_series(1,5) i;
insert into auth.users (id,phone,phone_confirmed_at,is_anonymous) values
  ('00000000-0000-0000-0000-000000000006','12025550143',now(),false),
  ('00000000-0000-0000-0000-000000000007','12025550144',null,false),
  ('00000000-0000-0000-0000-000000000008','12025550145',now(),true),
  ('00000000-0000-0000-0000-000000000009','',now(),false);
`);
await db.exec(sql);await db.exec(sql);
const login = i=>db.exec(`reset role; set role authenticated;set request.jwt.claim.sub='00000000-0000-0000-0000-00000000000${i}'`);
const rpc = async (fn,params=[]) => (await db.query('select public.we_'+fn+'('+params.map((_,i)=>'$'+(i+1)).join(',')+') as data',params)).rows[0].data;
const save = (scope,id=null,amt=100) => rpc('entry_save',[id,'2026-01-02',amt,'income','Зарплата',scope]);
await db.exec('set role anon');
await assert.rejects(rpc('entry_list'), /permission denied/);
await login(5);await assert.rejects(rpc('pair_state'),/подтверждённой/);
await login(1);
await assert.rejects(db.exec('select * from we_private.entries'),/permission denied/);
assert.equal(await rpc('pair_state'),null);
await assert.rejects(save('shared'),/пару/);await assert.rejects(save('personal',null,0));
const a=await save('personal');
// Existing installation contains records before the phone-only upgrade.
await login(6);await assert.rejects(rpc('entry_list'),{code:'42501'});
await db.exec('reset role');await db.exec(upgrade);await db.exec(upgrade);
await login(1);assert.deepEqual(await rpc('entry_list'),[a]);
await login(6);assert.deepEqual(await rpc('entry_list'),[]);
await assert.rejects(db.exec('select we_private.viewer()'),{code:'42501'});
await db.exec("set request.jwt.claim.sub = ''");await assert.rejects(rpc('entry_list'),{code:'42501'});
for (const i of [5,7,8,9]) {
  await login(i);
  await assert.rejects(save('personal'),{code:'42501'});
}
await db.exec('reset role; set role anon');
await assert.rejects(rpc('entry_list'),{code:'42501'});
await login(1);
const pair=await rpc('pair_create');assert.equal(pair.members,1);
const old=await rpc('pair_invite');
await db.exec("reset role; update we_private.members set valid_until=now()-interval '1 minute'");
await login(6);await assert.rejects(rpc('pair_join',[old]),/истёк/);
await login(1);
const invalid=await rpc('pair_invite');const code=await rpc('pair_invite');const shared=await save('shared');
await login(6);await assert.rejects(rpc('pair_join',[invalid]),/истёк/);
const b=await save('personal');assert.deepEqual(await rpc('pair_join',[code.toUpperCase()]),{id:pair.id,members:2});
const list=await rpc('entry_list');assert.equal(list.length,2);
assert.ok(!JSON.stringify(list).includes('12025550143'));assert.ok(list.some(e=>e.id===shared.id));assert.ok(!list.some(e=>e.id===a.id));
await assert.rejects(save('shared',shared.id),/автор/);await assert.rejects(rpc('entry_delete',[shared.id]),/недоступна/);
await login(3);assert.deepEqual(await rpc('entry_list'),[]);await assert.rejects(rpc('pair_join',[code]),/истёк/);
await login(1);await assert.rejects(rpc('pair_invite'),/два участника/);
assert.equal((await save('personal',shared.id,200)).amount,200);
await login(6);assert.deepEqual(await rpc('entry_list'),[b]);assert.deepEqual(await rpc('entry_delete',[b.id]),{id:b.id});
console.log('PASS');await db.close();
