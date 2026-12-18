import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';

const db = new PGlite();
const sql = name => readFileSync(new URL('../docs/accounts-auth'+name+'.sql',import.meta.url),'utf8');
const uid = i => '00000000-0000-0000-0000-00000000000'+i;
try {
  await db.exec(`create role authenticated; create role anon; create schema auth;
  create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,phone text,phone_confirmed_at timestamptz,
    is_anonymous boolean not null default false);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  insert into auth.users(id,email,email_confirmed_at) select ('00000000-0000-0000-0000-00000000000'||i)::uuid,
    'test'||i||'@example.test',case when i in (1,3,4) then now() else null end from generate_series(1,5) i;
  update auth.users set email=null,phone='12025550144',phone_confirmed_at=now() where id='${uid(2)}';`);
  await db.exec(sql(''));
  await db.exec(sql('-phone'));
  const login = async n=>db.exec(`reset role; set role authenticated;set request.jwt.claim.sub='${uid(n)}'`);
  const rpc = async (fn,params=[]) => (await db.query('select public.we_'+fn+'('+params.map((_,i)=>'$'+(i+1)).join(',')+') as data',params)).rows[0].data;
  const list = () => rpc('financial_date_list');
  const save = (id,token,date='2026-12-22',time='19:30',agenda='Обсудить общую цель',expected=null) =>
    rpc('financial_date_save',[id,token,date,time,agenda,expected]);
  const note = (id,token,answer,thanks,expected=null) => rpc('financial_date_note',[id,token,answer,thanks,expected]);
  const cancel = (id,token,expected) => rpc('financial_date_cancel',[id,token,expected]);
  await login(1);
  const pair = await rpc('pair_create');
  const inv = await rpc('pair_invite');
  await login(2);
  assert.deepEqual(await rpc('pair_join',[inv]),{id:pair.id,members:2});
  await login(3); await rpc('pair_create');
  await db.exec('reset role');
  await db.exec(sql('-financial-date'));
  await db.exec(sql('-financial-date'));
  assert.deepEqual((await db.query(`select
    pg_catalog.has_schema_privilege('authenticated','we_private','USAGE') as "usage",
    (select p.prosecdef from pg_proc p where p.oid='public.we_financial_date_list()'::regprocedure) as definer`)).rows[0],{usage:false,definer:false});
  await db.exec('set role anon');
  await assert.rejects(list(),{code:'42501'});
  await login(5);await assert.rejects(list(),{code:'42501'});
  await login(3);assert.deepEqual(await list(),{pair_version:null,meetings:[]});
  await login(4);assert.deepEqual(await list(),{pair_version:null,meetings:[]});

  await login(1);
  await assert.rejects(db.exec('select * from we_private.financial_dates'),{code:'42501'});
  await assert.rejects(db.exec('select we_private.financial_date_list()'),{code:'42501'});
  const data = await list();
  const token = data.pair_version;
  assert.match(token,/^[0-9a-f]{64}$/);
  assert.deepEqual(data.meetings,[]);
  const id = randomUUID(), keep = randomUUID();
  await assert.rejects(save(id,token,'2026-12-22','24:00'),{code:'22023'});
  await assert.rejects(save(id,token,'2026-12-22','19:30','я'.repeat(601)),{code:'22023'});
  assert.equal(await save(id,token),id);
  assert.equal(await save(id,token),id);
  assert.equal(await save(keep,token,'2026-12-25'),keep);
  const first = (await list()).meetings.find(m=>m.id===id);
  assert.equal(first.own,true);
  assert.equal(first.date,'2026-12-22');
  assert.equal(first.time,'19:30');
  assert.equal(first.mine,null);
  assert.equal(await save(id,token,'2026-12-22','20:00','Общая повестка',first.revision),id);
  const second = (await list()).meetings.find(m=>m.id===id);
  assert.notEqual(first.revision,second.revision);
  await assert.rejects(save(id,token,'2026-12-22','20:30','Устаревшая повестка',first.revision),{code:'PT409'});
  await assert.rejects(note(id,token,' ','\n'),{code:'22023'});
  assert.equal(await note(id,token,'Синтетический ответ автора','Синтетическое спасибо'),id);
  assert.equal(await note(id,token,'Синтетический ответ автора','Синтетическое спасибо'),id);
  const mine = (await list()).meetings.find(m=>m.id===id);
  assert.equal(mine.partner,null);
  assert.equal(mine.partner_ready,false);
  assert.equal(mine.mine.answer,'Синтетический ответ автора');

  await login(2);
  assert.equal((await list()).pair_version,token);
  const fromOther = (await list()).meetings.find(m=>m.id===id);
  assert.equal(fromOther.own,false);
  assert.equal(fromOther.agenda,'Общая повестка');
  assert.equal(fromOther.partner_ready,true);
  assert.equal(fromOther.partner,null);
  assert.ok(!JSON.stringify(fromOther).includes('Синтетический ответ автора'));
  await assert.rejects(save(id,token,'2026-12-22','20:30','Чужая правка',second.revision),{code:'42501'});
  await assert.rejects(cancel(id,token,second.revision),{code:'42501'});
  assert.equal(await note(id,token,'Синтетический ответ партнёра',''),id);
  assert.equal((await list()).meetings.find(m=>m.id===id).partner.answer,'Синтетический ответ автора');
  await login(1);
  assert.equal((await list()).meetings.find(m=>m.id===id).partner.answer,'Синтетический ответ партнёра');
  assert.equal(await note(id,token,'Исправленный ответ',' ',mine.mine.revision),id);
  await assert.rejects(note(id,token,'Устаревшая правка',' ',mine.mine.revision),{code:'PT409'});
  assert.equal(await cancel(id,token,second.revision),id);
  assert.equal(await cancel(id,token,second.revision),id);
  await assert.rejects(note(id,token,'Поздняя заметка',''),{code:'42501'});
  assert.equal((await list()).meetings.find(m=>m.id===id).cancelled,true);

  // Expose neither earlier content nor stale forms when either bound seat is replaced,
  // even if an administrator reuses the same pair UUID.
  await db.exec('reset role');
  await db.query('delete from we_private.members where user_id=$1',[uid(2)]);
  await db.query('insert into we_private.members(user_id,pair_id,seat) values($1,$2,2)',[uid(4),pair.id]);
  await login(4);
  const newer = await list();
  assert.notEqual(newer.pair_version,token);
  assert.deepEqual(newer.meetings,[]);
  await assert.rejects(note(keep,newer.pair_version,'Не из моей пары',''),{code:'42501'});
  await login(1);
  assert.deepEqual(await list(),newer);
  await assert.rejects(save(keep,token),{code:'42501'});
  await assert.rejects(note(keep,token,'Старое открытое окно',''),{code:'42501'});
  assert.equal(await save(randomUUID(),newer.pair_version) != null,true);
  await db.exec('reset role');
  // Replace through UPDATE as well, restoring the original account in the same seat.
  await db.query('update we_private.members set user_id=$1 where user_id=$2',[uid(2),uid(4)]);
  await login(2);
  const restored = await list();
  assert.notEqual(restored.pair_version,token);
  assert.notEqual(restored.pair_version,newer.pair_version);
  assert.deepEqual(restored.meetings,[]);
  await login(3);
  assert.deepEqual(await list(),{pair_version:null,meetings:[]});
  await assert.rejects(note(keep,token,'Не из пары',''),{code:'42501'});
  console.log('PASS: rights, confirmed viewers, mutual reveal, exact retry, stale conflicts, cancellation and pair replacement isolation');
} finally { await db.close(); }
