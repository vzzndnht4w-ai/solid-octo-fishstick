// Запуск из корня: npm ci --ignore-scripts && node test/purchase-plans.pglite.mjs.
// Вся схема, аккаунты, состав пары и данные существуют только в локальном PG в памяти.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

const db = new PGlite();
const sql = name => readFileSync(new URL('../docs/'+name+'.sql',import.meta.url),'utf8');
const uid = i => '00000000-0000-0000-0000-' + String(i).padStart(12,'0');
await db.exec(`create role authenticated; create role anon; create schema auth;
  create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
  $$;
  insert into auth.users select ('00000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid,
    'test'||i||'@example.test',case when i<>6 then now() end from generate_series(1,6) i;`);
await db.exec(sql('accounts-auth'));
await db.exec(sql('accounts-auth-client-features'));

const select = async (fn,params=[]) => (await db.query('select public.we_'+fn+
  '('+params.map((_,i)=>'$'+(i+1)).join(',')+') as data',params)).rows[0].data;
const login = i => db.exec("reset role; set role authenticated; set request.jwt.claim.sub='"+uid(i)+"'");
const list = () => select('purchase_plan_list');
const listOne = async id => (await list()).plans.find(p=>p.id===id);
const save = (id,version,title,amount,req=randomUUID()) => [id,req,version,'save',title,amount];
const act = (id,version,action,req=randomUUID()) => [id,req,version,action,null,null];
const apply = args => select('purchase_plan_apply',args);
const addEntry = (title,scope) => select('entry_save',[null,'2026-03-03',532,'expense',title,scope]);

await login(1);
assert.equal((await select('client_features')).purchase_plans,false);
await db.exec('reset role');await db.exec(sql('accounts-auth-purchase-plans'));
const purchaseSignatures = ['we_purchase_plan_list()', 'we_purchase_plan_apply(uuid,uuid,integer,text,text,text)'];
for (const signature of purchaseSignatures) {
  await db.exec('reset role; revoke execute on function public.'+signature+' from authenticated');
  await login(1);assert.equal((await select('client_features')).purchase_plans,false);
  await db.exec('reset role; grant execute on function public.'+signature+' to authenticated');
  await login(1);assert.equal((await select('client_features')).purchase_plans,true);
}


await login(6);await assert.rejects(list(),{code:'42501'});
await db.exec('reset role; set role anon');
await assert.rejects(list(),{code:'42501'});
await assert.rejects(apply(save(randomUUID(),0,'Без доступа','123')),{code:'42501'});

await login(1);
assert.deepEqual(await list(),{paired:false,partner_ready:false,plans:[]});
await assert.rejects(apply(save(randomUUID(),0,'Сначала пара','123')),{code:'42501'});
await select('pair_create');
const firstCode = await select('pair_invite');
assert.deepEqual(await list(),{paired:true,partner_ready:false,plans:[]});
await assert.rejects(db.exec('select * from we_private.purchase_plans'),{code:'42501'});
await assert.rejects(db.exec('select * from we_private.purchase_plan_receipts'),{code:'42501'});
for (const value of ['0','+123','1.23','01','9007199254740992',null])
  await assert.rejects(apply(save(randomUUID(),0,'Некорректно',value)),{code:'22023'});
const purchase = randomUUID(), draftRequest = save(purchase,0,' Кофеварка ','9007199254740991');
assert.deepEqual(await apply(draftRequest),{id:purchase,version:1});
assert.deepEqual(await apply(draftRequest),{id:purchase,version:1});
await assert.rejects(apply(save(purchase,0,'Другое','10',draftRequest[1])),{code:'PT409'});
await assert.rejects(apply(act(purchase,1,'submit')),{code:'PT409'});
assert.deepEqual(await listOne(purchase),{
  id:purchase,title:'Кофеварка',amount:'9007199254740991',status:'draft',version:1,mine:true,
});
await addEntry('Личное, не план','personal');
await addEntry('Общее, не план','shared');
const authorEntries = await select('entry_list');

await login(2);
await select('pair_join',[firstCode]);
assert.deepEqual(await list(),{paired:true,partner_ready:true,plans:[]});
await assert.rejects(apply(act(purchase,1,'approve')),{code:'42501'});
const partnerEntries = await select('entry_list');
assert.ok(partnerEntries.every(e=>e.scope==='shared'));

await login(1);
assert.deepEqual(await apply(save(purchase,1,'Новая кофеварка','120005')),{id:purchase,version:2});
const send = act(purchase,2,'submit');
assert.deepEqual(await apply(send),{id:purchase,version:3});
await assert.rejects(apply(act(purchase,3,'approve')),{code:'42501'});
await assert.rejects(apply(save(purchase,3,'Нельзя поменять одобряемую сумму','1')),{code:'PT409'});

await login(3);await select('pair_create');const otherCode = await select('pair_invite');
await login(4);await select('pair_join',[otherCode]);
assert.deepEqual(await list(),{paired:true,partner_ready:true,plans:[]});
await assert.rejects(apply(act(purchase,3,'approve')),{code:'42501'});

await login(2);
assert.deepEqual(await listOne(purchase),{id:purchase,title:'Новая кофеварка',amount:'120005',status:'pending',version:3,mine:false});
await assert.rejects(apply(act(purchase,2,'approve')),{code:'PT409'});
await assert.rejects(apply(act(purchase,3,'withdraw')),{code:'42501'});
const approve = act(purchase,3,'approve');
assert.deepEqual(await apply(approve),{id:purchase,version:4});
assert.deepEqual(await apply(approve),{id:purchase,version:4});
await assert.rejects(apply(act(purchase,3,'reject',approve[1])),{code:'PT409'});
await assert.rejects(apply(act(purchase,4,'reject')),{code:'PT409'});
assert.deepEqual(await select('entry_list'),partnerEntries);

await login(1);
assert.deepEqual(await apply(send),{id:purchase,version:3}); // Receipt persists after the partner acts.
assert.deepEqual(await apply(draftRequest),{id:purchase,version:1});
assert.equal((await listOne(purchase)).status,'approved');
assert.deepEqual(await select('entry_list'),authorEntries);
const rejected = randomUUID(), withdrawn = randomUUID(), privateDraft = randomUUID();
for (const id of [rejected,withdrawn,privateDraft]) await apply(save(id,0,'Ещё одна покупка','1050'));
for (const id of [rejected,withdrawn]) await apply(act(id,1,'submit'));
await apply(act(withdrawn,2,'withdraw'));
await apply(act(privateDraft,1,'withdraw'));
await login(2);
assert.equal(await listOne(privateDraft),undefined);
assert.equal((await listOne(withdrawn)).status,'withdrawn');
await assert.rejects(apply(act(withdrawn,2,'approve')),{code:'PT409'});
assert.deepEqual(await apply(act(rejected,2,'reject')),{id:rejected,version:3});
assert.equal((await listOne(rejected)).status,'rejected');
assert.deepEqual(await select('entry_list'),partnerEntries);

// Reinstall and membership revocation use only the ephemeral database, not an app endpoint.
await db.exec('reset role');await db.exec(sql('accounts-auth-purchase-plans'));
await login(1);
assert.equal((await listOne(purchase)).status,'approved');
assert.equal((await listOne(rejected)).status,'rejected');
assert.deepEqual(await select('entry_list'),authorEntries);
const stale = randomUUID();
await apply(save(stale,0,'Покупка перед сменой пары','500'));
await apply(act(stale,1,'submit'));
await db.exec('reset role');await db.query('delete from we_private.members where user_id=$1',[uid(2)]);
await login(2);
assert.deepEqual(await list(),{paired:false,partner_ready:false,plans:[]});
await assert.rejects(apply(approve),{code:'42501'});
await assert.rejects(apply(act(stale,2,'approve')),{code:'42501'});
await login(1);const replacementCode = await select('pair_invite');
await login(5);await select('pair_join',[replacementCode]);
assert.deepEqual(await list(),{paired:true,partner_ready:true,plans:[]});
await assert.rejects(apply(act(stale,2,'approve')),{code:'42501'});
await login(1);
assert.equal((await listOne(stale)).status,'pending');
await apply(act(stale,2,'withdraw'));
const replacement = randomUUID();
await apply(save(replacement,0,'Только для новой пары','700'));
await apply(act(replacement,1,'submit'));
await login(5);
assert.deepEqual((await list()).plans.map(p=>p.id),[replacement]);
await db.exec('reset role');await db.query('delete from we_private.members where user_id=$1',[uid(1)]);
await login(5);
assert.deepEqual((await list()).plans,[]);
await assert.rejects(apply(act(replacement,2,'approve')),{code:'42501'});

console.log('PASS: purchases, two members and a second pair, retries, stale/final actions and revocation; no journal mutation');
await db.close();
