import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
const db=new PGlite(), user=i=>'00000000-0000-0000-0000-00000000000'+i;
const sql=name=>readFileSync(new URL('../docs/accounts-auth-'+name+'.sql',import.meta.url),'utf8');
await db.exec(`create role authenticated; create role anon; create schema auth;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,
  phone text,phone_confirmed_at timestamptz,is_anonymous boolean not null default false);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
insert into auth.users(id,email,email_confirmed_at)
select ('00000000-0000-0000-0000-00000000000'||i)::uuid, i||'@example.test', case when i<5 then now() end
from generate_series(1,5) i;`);
await db.exec(readFileSync(new URL('../docs/accounts-auth.sql',import.meta.url),'utf8'));
await db.exec(sql('phone')); await db.exec(sql('schedules')); await db.exec(sql('schedules'));
const login=i=>db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user(i)}'`);
const rpc=async(name,params=[])=> (await db.query('select public.we_'+name+'('+params.map((_,i)=>'$'+(i+1)).join(',')+') as data',params)).rows[0].data;

const make=(o={})=>({id:randomUUID(),scope:'personal',kind:'expense',title:'План',amount:'9007199254740993',
  date:'2028-02-28',cadence:'monthly',subscription:false,revision:null,...o});
const save=p=>rpc('schedule_save',[p.id,p.scope,p.kind,p.title,p.amount,p.date,p.cadence,p.subscription,p.revision]);
const list=()=>rpc('schedule_list');
const pause=(p,paused)=>rpc('schedule_set_paused',[p.id,paused,p.revision]);
const my=make({title:'Личный план'}), joint=make({scope:'shared',title:'Общая подписка',subscription:true});
await db.exec('set role anon');
await assert.rejects(list(),{code:'42501'});
await assert.rejects(save(my),{code:'42501'});
await login(5); await assert.rejects(list(),{code:'42501'});
await login(1); await assert.rejects(db.exec('select * from we_private.schedules'),{code:'42501'});
await assert.rejects(save(joint),{code:'42501'});
const pair=await rpc('pair_create'), code=await rpc('pair_invite');
assert.equal((await rpc('entry_save',[null,'2028-02-01',100,'income','Существующая операция','shared'])).amount,100);
const journal=await rpc('entry_list');
for (const opts of [{title:'\t'},{title:'ц'.repeat(81)},{amount:'01'},{amount:'-1'},{amount:'0'},{amount:'1e2'},{amount:'1\n'},
  {amount:'1000000000000000000'},{date:'2028-02-29'},{date:'infinity'},{cadence:'weekly'},{subscription:true,kind:'income'},
  {subscription:true,cadence:'once'}, {scope:'other'},{kind:'transfer'}])
  await assert.rejects(save(make(opts)),{code:'22023'});
assert.equal(await save(my),my.id);
assert.equal(await save(my),my.id);
assert.equal(await save(joint),joint.id);
const prev=(await list()).find(x=>x.id===joint.id);
assert.equal(prev.amount,'9007199254740993');
assert.equal(prev.subscription,true);
assert.equal(await save(joint),joint.id);
await assert.rejects(save({...joint,title:'Тот же ID, другие параметры'}),{code:'PT409'});
assert.equal((await list()).length,2);
assert.ok(!(await list()).some(x=>Object.hasOwn(x,'pair_id')));
await login(2);
assert.deepEqual(await rpc('pair_join',[code]),{id:pair.id,members:2});
assert.deepEqual(await list(),[prev]);
await assert.rejects(save({...joint,title:'Подмена',revision:prev.revision}),{code:'42501'});
await assert.rejects(pause(prev,true),{code:'42501'});
await assert.rejects(save({...my,title:'Чужое'}),{code:'42501'});
await login(3); await rpc('pair_create'); assert.deepEqual(await list(),[]);
await assert.rejects(save({...joint,title:'Другая пара',revision:prev.revision}),{code:'42501'});
await login(1);
await assert.rejects(save({...joint,scope:'personal',revision:prev.revision}),{code:'42501'});
await save({...joint,amount:'999999999999999999',revision:prev.revision});
const updated=(await list()).find(x=>x.id===joint.id);
assert.equal(updated.amount,'999999999999999999');
await assert.rejects(save({...joint,amount:'2',revision:prev.revision}),{code:'PT409'});
await assert.rejects(pause(prev,true),{code:'PT409'});
assert.equal(await pause(updated,true),joint.id);
assert.equal(await pause(updated,true),joint.id);
const paused=(await list()).find(x=>x.id===joint.id);
await assert.rejects(pause(updated,false),{code:'PT409'});
await pause(paused,false);
await login(2); assert.equal((await list())[0].paused,false);
await login(1); assert.deepEqual(await rpc('entry_list'),journal);
await db.close();
console.log('PASS: schedule ACL, date/amount, conflicts/replays, no journal changes');
