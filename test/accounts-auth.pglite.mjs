// Отдельный тест на локальном PostgreSQL в памяти. Запуск из корня проекта
// npm install --no-save --package-lock=false @electric-sql/pglite
// node test/accounts-auth.pglite.mjs
// Данные auth.users и auth.uid() изолированы от настоящего Supabase.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite();
const sql = readFileSync(new URL('../docs/accounts-auth.sql', import.meta.url),'utf8');
await db.exec(`create role authenticated; create role anon; create schema auth;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select current_setting('request.jwt.claim.sub')::uuid $$;
insert into auth.users select ('00000000-0000-0000-0000-00000000000'||i)::uuid, 'test'||i||'@example.test', case when i<5 then now() end from generate_series(1,5) i;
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
const pair=await rpc('pair_create');assert.equal(pair.members,1);
const old=await rpc('pair_invite');
await db.exec("reset role; update we_private.members set valid_until=now()-interval '1 minute'");
await login(2);await assert.rejects(rpc('pair_join',[old]),/истёк/);
await login(1);
const invalid=await rpc('pair_invite');const code=await rpc('pair_invite');const shared=await save('shared');
await login(2);await assert.rejects(rpc('pair_join',[invalid]),/истёк/);
const b=await save('personal');assert.deepEqual(await rpc('pair_join',[code.toUpperCase()]),{id:pair.id,members:2});
const list=await rpc('entry_list');assert.equal(list.length,2);assert.ok(list.some(e=>e.id===shared.id));assert.ok(!list.some(e=>e.id===a.id));
await assert.rejects(save('shared',shared.id),/автор/);await assert.rejects(rpc('entry_delete',[shared.id]),/недоступна/);
await login(3);assert.deepEqual(await rpc('entry_list'),[]);await assert.rejects(rpc('pair_join',[code]),/истёк/);
await login(1);await assert.rejects(rpc('pair_invite'),/два участника/);
assert.equal((await save('personal',shared.id,200)).amount,200);
await login(2);assert.deepEqual(await rpc('entry_list'),[b]);assert.deepEqual(await rpc('entry_delete',[b.id]),{id:b.id});
console.log('PASS');await db.close();
