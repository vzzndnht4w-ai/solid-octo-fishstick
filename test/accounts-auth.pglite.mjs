// Отдельный тест на локальном PostgreSQL в памяти. Запуск из корня проекта
// npm ci --ignore-scripts
// npm run test:db
// Данные auth.users и auth.uid() изолированы от настоящего Supabase.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {testGoalPlans} from './goal-plans.pglite.mjs';
const db = new PGlite();
const sql = readFileSync(new URL('../docs/accounts-auth.sql', import.meta.url),'utf8');
const upgrade = readFileSync(new URL('../docs/accounts-auth-phone.sql', import.meta.url),'utf8');
const walletsUpgrade = readFileSync(new URL('../docs/accounts-auth-wallets.sql',import.meta.url),'utf8');
const transfersUpgrade = readFileSync(new URL('../docs/accounts-auth-transfers.sql',import.meta.url),'utf8');
const adjustmentsUpgrade = readFileSync(new URL('../docs/accounts-auth-adjustments.sql',import.meta.url),'utf8');
const categoriesUpgrade = readFileSync(new URL('../docs/accounts-auth-categories.sql',import.meta.url),'utf8');
const budgetsUpgrade = readFileSync(new URL('../docs/accounts-auth-budgets.sql',import.meta.url),'utf8');
const featureUpgrade = readFileSync(new URL('../docs/accounts-auth-client-features.sql',import.meta.url),'utf8');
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
// The baseline setup is repeatable before trash, without discarding the phone upgrade.
await db.exec(sql);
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
// Upgrade a populated installation with an email owner and a verified phone partner.
await login(1);
const keptPersonal = await save('personal');
const keptShared = await rpc('entry_save',[null,'2026-04-14',2713,'expense','Тестовый общий расход','shared']);
await login(6);
const partnerPersonal = await save('personal');
const beforeUpgradePartner = await rpc('entry_list');
assert.ok(beforeUpgradePartner.some(row => row.id === keptShared.id));
assert.ok(!beforeUpgradePartner.some(row => row.id === keptPersonal.id));
const trashUpgrade = readFileSync(new URL('../docs/accounts-auth-trash.sql',import.meta.url),'utf8');
await db.exec('reset role');
await assert.rejects(db.exec(walletsUpgrade),/Сначала установите SQL корзины/);
await db.exec('rollback');
await assert.rejects(db.exec(transfersUpgrade),/Сначала установите SQL счетов/);
await db.exec('rollback');
await db.exec(trashUpgrade);
await login(6);
await assert.rejects(rpc('client_features'),{code:'42883'});
assert.deepEqual(await rpc('entry_list'),beforeUpgradePartner);
await db.exec('reset role');await db.exec(featureUpgrade);await db.exec(featureUpgrade);
const noOptionalFeatures = {wallets:false,transfers:false,adjustments:false,categories:false,budgets:false,goals:false,schedules:false,purchase_plans:false,'financial-date':false,challenges:false};
await login(1);assert.deepEqual(await rpc('client_features'),noOptionalFeatures);
await login(6);assert.deepEqual(await rpc('client_features'),noOptionalFeatures);
assert.deepEqual(await rpc('entry_list'),beforeUpgradePartner);
assert.deepEqual(await rpc('entry_trash'),[]);
await assert.rejects(rpc('entry_to_trash',[keptShared.id]),{code:'42501'});
await assert.rejects(rpc('entry_delete',[keptShared.id]),{code:'42501'});
await assert.rejects(rpc('entry_restore',[keptShared.id]),{code:'42501'});

await login(1);
assert.deepEqual(await rpc('entry_to_trash',[keptShared.id]),{id:keptShared.id});
const [{deleted_at:deletedAt,expires_at:expiresAt,...trashedShared}] = await rpc('entry_trash');
assert.deepEqual(trashedShared,keptShared);
assert.equal(Date.parse(expiresAt)-Date.parse(deletedAt),30*24*60*60*1000);
assert.ok(!(await rpc('entry_list')).some(row => row.id === keptShared.id));
await assert.rejects(save('personal',keptShared.id,1),/корзине/);
assert.deepEqual(await rpc('entry_to_trash',[keptShared.id]),{id:keptShared.id});
assert.deepEqual(await rpc('entry_delete',[keptShared.id]),{id:keptShared.id});
assert.equal((await rpc('entry_trash'))[0].deleted_at,deletedAt);

await login(6);
assert.deepEqual(await rpc('entry_list'),[partnerPersonal]);
assert.deepEqual(await rpc('entry_trash'),[]);
await assert.rejects(rpc('entry_restore',[keptShared.id]),{code:'42501'});
await assert.rejects(rpc('entry_delete',[keptShared.id]),{code:'42501'});
await assert.rejects(save('personal',keptShared.id),{code:'42501'});
await assert.rejects(db.exec('select deleted_at from we_private.entries'),{code:'42501'});
await login(3);
assert.deepEqual(await rpc('entry_list'),[]);
assert.deepEqual(await rpc('entry_trash'),[]);
await assert.rejects(rpc('entry_restore',[keptShared.id]),{code:'42501'});
await login(5);
await assert.rejects(rpc('entry_trash'),{code:'42501'});
await assert.rejects(rpc('entry_to_trash',[keptShared.id]),{code:'42501'});
await assert.rejects(rpc('entry_restore',[keptShared.id]),{code:'42501'});
await db.exec('reset role; set role anon');
await assert.rejects(rpc('entry_trash'),{code:'42501'});
await assert.rejects(rpc('entry_to_trash',[keptShared.id]),{code:'42501'});
await assert.rejects(rpc('entry_restore',[keptShared.id]),{code:'42501'});

// Replaying the shipped setup cannot roll back RPC isolation or compatibility.
await db.exec('reset role');
await assert.rejects(db.exec(sql), /Корзина уже установлена/);
await db.exec('rollback');
await login(6);
assert.deepEqual(await rpc('entry_list'),[partnerPersonal]);

// Reapplying the additive upgrade never renews or removes a saved deletion.
await db.exec('reset role');await db.exec(trashUpgrade);
await login(1);
assert.equal((await rpc('entry_trash'))[0].deleted_at,deletedAt);
assert.deepEqual(await rpc('entry_restore',[keptShared.id]),{id:keptShared.id});
assert.deepEqual(await rpc('entry_restore',[keptShared.id]),{id:keptShared.id});
assert.deepEqual(await rpc('entry_trash'),[]);
await login(6);assert.deepEqual(await rpc('entry_list'),beforeUpgradePartner);

// The legacy RPC can safely put a personal row in its author's trash, too.
assert.deepEqual(await rpc('entry_delete',[partnerPersonal.id]),{id:partnerPersonal.id});
assert.deepEqual((await rpc('entry_trash')).map(row=>row.id),[partnerPersonal.id]);
await login(1);assert.deepEqual(await rpc('entry_trash'),[]);
await login(6);
const moment = "clock_timestamp() - interval '720 hours'";
await db.exec('reset role');
await db.query(`update we_private.entries set deleted_at=${moment} where id=$1`,[partnerPersonal.id]);
await login(6);
assert.deepEqual(await rpc('entry_trash'),[]);
assert.ok(!(await rpc('entry_list')).some(row => row.id === partnerPersonal.id));
await assert.rejects(rpc('entry_restore',[partnerPersonal.id]),/Срок восстановления/);
await assert.rejects(save('personal',partnerPersonal.id),/корзине/);
await db.exec('reset role');
const retained = await db.query('select amount, scope, deleted_at from we_private.entries where id=$1',[partnerPersonal.id]);
assert.equal(retained.rows.length,1);assert.equal(Number(retained.rows[0].amount),partnerPersonal.amount);
assert.equal(retained.rows[0].scope,'personal');assert.ok(retained.rows[0].deleted_at);

// Preserve old active records; anonymous and unverified callers never reach wallet data.
await login(1);
const beforeWallets = await rpc('entry_list');
await db.exec('reset role');
await db.exec(walletsUpgrade);
await db.exec(walletsUpgrade);
await login(1);
assert.deepEqual(await rpc('entry_list'),beforeWallets.map(e=>({...e,wallet_id:null})));
assert.deepEqual(await rpc('wallet_list'),[]);
const wallet = (scope,name,kind='card',id=null)=>rpc('wallet_save',[id,scope,name,kind]);
const archive = (id,archived=true)=>rpc('wallet_set_archived',[id,archived]);
const linked = (scope,walletId,amount=65,kind='expense',id=null)=>rpc('entry_save_with_wallet',[
  id,'2026-06-02',amount,kind,'Тестовая операция со счётом',scope,walletId,
]);
const walletFrom = async id => (await rpc('wallet_list')).find(w=>w.id===id);
await assert.rejects(wallet('personal','    '),{code:'22023'});
await assert.rejects(wallet('personal','x'.repeat(49)),{code:'22023'});
await assert.rejects(wallet('personal','Тип','invalid'),{code:'22023'});
const personalWallet = await wallet('personal',' Карман ','cash');
const sharedWallet = await wallet('shared','Быт');
assert.equal((await wallet('shared','Быт','card',sharedWallet.id)).id,sharedWallet.id);
assert.equal((await rpc('wallet_list')).length,2);
assert.equal((await walletFrom(personalWallet.id)).name,'Карман');
assert.equal((await walletFrom(sharedWallet.id)).balance,'0');
assert.equal((await walletFrom(sharedWallet.id)).pair_id,undefined);
await assert.rejects(wallet('personal','Не сменить область','cash',sharedWallet.id),{code:'42501'});
await assert.rejects(linked('shared',personalWallet.id),{code:'42501'});
await assert.rejects(linked('personal',sharedWallet.id),{code:'42501'});
await assert.rejects(db.exec('select * from we_private.wallets'),{code:'42501'});
await assert.rejects(db.exec('select * from we_private.entry_save_wallet(null,null,null,null,null,null,null,false)'),{code:'42501'});
const ownLinked = await linked('personal',personalWallet.id,20,'income');
const sharedLinked = await linked('shared',sharedWallet.id,100,'income');
assert.equal((await walletFrom(personalWallet.id)).balance,'20');
assert.equal((await walletFrom(sharedWallet.id)).balance,'100');
assert.equal((await save('shared',sharedLinked.id,101)).wallet_id,sharedWallet.id);
await assert.rejects(save('personal',sharedLinked.id,102),{code:'42501'});
assert.equal((await walletFrom(sharedWallet.id)).balance,'101');
await assert.rejects(linked('shared',sharedWallet.id,0),{code:'23514'});
assert.equal((await walletFrom(sharedWallet.id)).balance,'101');

// A verified phone partner may choose the shared wallet for their own shared entry, not mutate the wallet.
await login(6);
assert.equal(await walletFrom(personalWallet.id),undefined);
assert.equal((await walletFrom(sharedWallet.id)).balance,'101');
await assert.rejects(linked('personal',personalWallet.id),{code:'42501'});
await assert.rejects(wallet('shared','Не ваше имя','other',sharedWallet.id),{code:'42501'});
await assert.rejects(archive(sharedWallet.id),{code:'42501'});
await assert.rejects(linked('shared',sharedWallet.id,1,'expense',sharedLinked.id),{code:'42501'});
const partnerLinked = await linked('shared',sharedWallet.id,40);
assert.equal((await walletFrom(sharedWallet.id)).balance,'61');
await rpc('entry_to_trash',[partnerLinked.id]);
assert.equal((await rpc('entry_trash')).find(e=>e.id===partnerLinked.id).wallet_id,sharedWallet.id);
assert.equal((await walletFrom(sharedWallet.id)).balance,'101');
await assert.rejects(linked('shared',sharedWallet.id,15,'expense',partnerLinked.id),{code:'42501'});
await rpc('entry_restore',[partnerLinked.id]);
assert.equal((await walletFrom(sharedWallet.id)).balance,'61');

await login(3);
await assert.rejects(wallet('shared','Нет пары'),/пару/);
assert.deepEqual(await rpc('wallet_list'),[]);
await assert.rejects(linked('personal',personalWallet.id),{code:'42501'});
await login(5);
await assert.rejects(rpc('wallet_list'),{code:'42501'});
await assert.rejects(wallet('personal','Не подтверждён'),{code:'42501'});
await db.exec('reset role; set role anon');
await assert.rejects(rpc('wallet_list'),{code:'42501'});
await assert.rejects(linked('shared',sharedWallet.id),{code:'42501'});
await assert.rejects(archive(sharedWallet.id),{code:'42501'});

await login(1);
await archive(sharedWallet.id);
const firstArchive = (await walletFrom(sharedWallet.id)).archived_at;
assert.ok(firstArchive);
await archive(sharedWallet.id);
assert.equal((await walletFrom(sharedWallet.id)).archived_at,firstArchive);
assert.equal((await walletFrom(sharedWallet.id)).balance,'61');
await assert.rejects(wallet('shared','Не менять архивный','cash',sharedWallet.id),{code:'42501'});
await assert.rejects(linked('shared',sharedWallet.id,10),{code:'42501'});
assert.equal((await linked('shared',sharedWallet.id,100,'income',sharedLinked.id)).wallet_id,sharedWallet.id);
assert.equal((await save('shared',sharedLinked.id,101)).wallet_id,sharedWallet.id);
await assert.rejects(save('personal',sharedLinked.id,100),{code:'42501'});
await login(6);
await assert.rejects(linked('shared',sharedWallet.id,10),{code:'42501'});
await login(1);
await archive(sharedWallet.id,false);
assert.equal((await walletFrom(sharedWallet.id)).archived_at,null);
assert.equal((await linked('personal',null,20,'income',ownLinked.id)).wallet_id,null);
assert.equal((await walletFrom(personalWallet.id)).balance,'0');
const large = 9007199254740991;
await linked('personal',personalWallet.id,large,'income');
await linked('personal',personalWallet.id,large,'income');
assert.equal((await walletFrom(personalWallet.id)).balance,String(2n*BigInt(large)));
await linked('personal',personalWallet.id,7,'expense');
assert.equal((await walletFrom(personalWallet.id)).balance,String(2n*BigInt(large)-7n));

// Guard older setup from reintroducing writes that don't know about wallet links.
await db.exec('reset role');
await assert.rejects(db.exec(trashUpgrade),/Счета уже установлены/);
await db.exec('rollback');
await db.exec(walletsUpgrade);
await login(1);
assert.equal((await walletFrom(sharedWallet.id)).balance,'61');
assert.equal((await rpc('entry_list')).find(e=>e.id===sharedLinked.id).wallet_id,sharedWallet.id);

// Synthetic membership change only: old shared wallet is inaccessible in a different pair.
await login(3);
const newPair=await rpc('pair_create');
const newWallet=await wallet('shared','Другой общий счёт');
const newInvite=await rpc('pair_invite');
await db.exec('reset role');
await db.query('delete from we_private.members where user_id=$1',[partnerLinked.owner]);
await login(6);
assert.deepEqual(await rpc('pair_join',[newInvite]),{id:newPair.id,members:2});
assert.equal(await walletFrom(sharedWallet.id),undefined);
assert.equal((await walletFrom(newWallet.id)).balance,'0');
await assert.rejects(linked('shared',sharedWallet.id),{code:'42501'});
await assert.rejects(save('shared',partnerLinked.id,39),{code:'42501'});
await login(3);
assert.ok(!(await rpc('entry_list')).some(e=>e.id===partnerLinked.id));
assert.equal((await walletFrom(newWallet.id)).balance,'0');
await login(1);
assert.equal(await walletFrom(newWallet.id),undefined);
assert.equal((await walletFrom(sharedWallet.id)).balance,'61');

// The transfer migration is additive. Snapshot pre-upgrade income, expenses, and balances.
await login(1);
const pocket = await wallet('personal','Сейф','cash');
const walletLedger = await rpc('wallet_list');
const existingLedger = await rpc('entry_list');
await db.exec('reset role');
await assert.rejects(db.exec(adjustmentsUpgrade),/Сначала установите SQL переводов/);
await db.exec('rollback');
await db.exec(transfersUpgrade);await db.exec(transfersUpgrade);
await login(1);
assert.deepEqual(await rpc('wallet_list'),walletLedger);
assert.deepEqual(await rpc('entry_list'),existingLedger);
assert.deepEqual(await rpc('transfer_list'),[]);
const move = (from,to,amount=10,id=randomUUID(),title='Тест',date='2026-06-02') =>
  rpc('transfer_create',[id,date,amount,title,from,to]);
const denial = {code:'42501',message:'Для перевода нужны два доступных счёта в одной области'};
const exact = async (id,expected)=>assert.equal((await walletFrom(id)).balance,String(expected));
await assert.rejects(move(pocket.id,pocket.id),{code:'22023'});
await assert.rejects(move(null,pocket.id),{code:'22023'});
await assert.rejects(move(pocket.id,personalWallet.id,10,null),{code:'22023'});
await assert.rejects(move(pocket.id,personalWallet.id,0),{code:'22023'});
await assert.rejects(move(pocket.id,personalWallet.id,-1),{code:'22023'});
await assert.rejects(move(pocket.id,personalWallet.id,'9007199254740992'),{code:'22023'});
await assert.rejects(move(pocket.id,personalWallet.id,10,randomUUID(),'x'.repeat(151)),{code:'22023'});
await assert.rejects(move(pocket.id,personalWallet.id,10,randomUUID(),null,'2026-02-29'),{code:'22008'});
await assert.rejects(move(pocket.id,personalWallet.id,10,randomUUID(),null,null),{code:'22023'});
await assert.rejects(move(pocket.id,randomUUID()),denial);
await assert.rejects(move(pocket.id,sharedWallet.id),denial);
await assert.rejects(move(sharedWallet.id,newWallet.id),denial);
assert.deepEqual(await rpc('transfer_list'),[]);
assert.deepEqual(await rpc('wallet_list'),walletLedger);
await assert.rejects(db.exec('select * from we_private.transfers'),{code:'42501'});

const starting = 2n*BigInt(large)-7n;
const personalMoveId = randomUUID();
const personalMove = await move(personalWallet.id,pocket.id,large,personalMoveId,' Забрать наличные ');
assert.deepEqual(personalMove,{
  id:personalMoveId,owner:personalWallet.owner,scope:'personal',kind:'transfer',date:'2026-06-02',
  amount:large,title:'Забрать наличные',from_wallet_id:personalWallet.id,to_wallet_id:pocket.id,
});
assert.deepEqual(await move(personalWallet.id,pocket.id,large,personalMoveId,'Забрать наличные'),personalMove);
await assert.rejects(move(personalWallet.id,pocket.id,large-1,personalMoveId,'Забрать наличные'),{code:'42501'});
await assert.rejects(move(pocket.id,personalWallet.id,large,personalMoveId,'Забрать наличные'),{code:'42501'});
await assert.rejects(move(personalWallet.id,pocket.id,large,personalMoveId,'Другая подпись'),{code:'42501'});
await exact(personalWallet.id,starting-BigInt(large));
await exact(pocket.id,large);
assert.deepEqual(await rpc('transfer_list'),[personalMove]);
assert.deepEqual(await rpc('entry_list'),existingLedger);
await assert.rejects(rpc('entry_delete',[personalMove.id]),{code:'42501'});

// Archive both directions; retry still works and does not create another movement.
await archive(pocket.id);
await assert.rejects(move(pocket.id,personalWallet.id),denial);
await assert.rejects(move(personalWallet.id,pocket.id),denial);
assert.deepEqual(await move(personalWallet.id,pocket.id,large,personalMoveId,'Забрать наличные'),personalMove);
await exact(pocket.id,large);
await archive(pocket.id,false);
const empty = await wallet('personal','Пустой счёт','other');
const negative = await move(empty.id,pocket.id,23,randomUUID(),null,'2028-02-29');
assert.equal(negative.title,'');
await exact(empty.id,-23);
await exact(pocket.id,BigInt(large)+23n);
const totals = await rpc('wallet_list');
assert.equal(totals.filter(w=>w.scope==='personal').reduce((n,w)=>n+BigInt(w.balance),0n),starting);

// The transaction rolls both legs back; the old save still preserves wallet links.
const aborted = randomUUID();
const count = (await rpc('transfer_list')).length;
await db.exec('begin');
await move(empty.id,pocket.id,100,aborted);
await exact(empty.id,-123);
await exact(pocket.id,BigInt(large)+123n);
await db.exec('rollback');
await exact(empty.id,-23);
await exact(pocket.id,BigInt(large)+23n);
assert.equal((await rpc('transfer_list')).length,count);
assert.deepEqual(await rpc('entry_list'),existingLedger);
assert.equal((await save('shared',sharedLinked.id,101)).wallet_id,sharedWallet.id);

await login(6);
assert.deepEqual(await rpc('transfer_list'),[]);
await assert.rejects(move(personalWallet.id,pocket.id),denial);
const destination = await wallet('shared','Общие покупки');
const pairMovement = await move(newWallet.id,destination.id,95);
assert.equal(pairMovement.scope,'shared');
await exact(newWallet.id,-95);
await exact(destination.id,95);
await login(3);
assert.deepEqual(await rpc('transfer_list'),[pairMovement]);
await exact(newWallet.id,-95);
await exact(destination.id,95);
await assert.rejects(move(newWallet.id,destination.id,95,pairMovement.id),{code:'42501'});
await assert.rejects(move(newWallet.id,sharedWallet.id),denial);
await login(1);
assert.ok(!(await rpc('transfer_list')).some(t=>t.id===pairMovement.id));
await login(5);
await assert.rejects(rpc('transfer_list'),{code:'42501'});
await assert.rejects(move(newWallet.id,destination.id),{code:'42501'});
await db.exec('reset role; set role anon');
await assert.rejects(rpc('transfer_list'),{code:'42501'});
await assert.rejects(move(newWallet.id,destination.id),{code:'42501'});

// Synthetic re-pairing cannot expose old transfers or recognize a former pair's retry.
await login(4);
const laterPair = await rpc('pair_create');
const laterInvite = await rpc('pair_invite');
await db.exec('reset role');
await db.query('delete from we_private.members where user_id=$1',[pairMovement.owner]);
await login(6);
assert.deepEqual(await rpc('pair_join',[laterInvite]),{id:laterPair.id,members:2});
assert.deepEqual(await rpc('transfer_list'),[]);
await assert.rejects(move(newWallet.id,destination.id,95,pairMovement.id),denial);
await login(4);
assert.deepEqual(await rpc('transfer_list'),[]);
await login(3);
assert.deepEqual(await rpc('transfer_list'),[pairMovement]);
await exact(newWallet.id,-95);
await exact(destination.id,95);

// Reapplying transfers keeps balances, while the shipped earlier wallet setup refuses rollback.
await db.exec('reset role');
await assert.rejects(db.exec(walletsUpgrade),/Переводы уже установлены/);
await db.exec('rollback');
await db.exec(transfersUpgrade);
await login(3);
await exact(newWallet.id,-95);
await exact(destination.id,95);
assert.deepEqual(await rpc('transfer_list'),[pairMovement]);

// Adjustment upgrade: existing values survive, and only newly created empty personal accounts can open.
await login(1);
const oldEmpty = await wallet('personal','Старый пустой счёт');
const beforeAdjustmentWallets = await rpc('wallet_list');
const beforeAdjustmentEntries = await rpc('entry_list');
const beforeAdjustmentTransfers = await rpc('transfer_list');
await db.exec('reset role');
await assert.rejects(db.exec(budgetsUpgrade),/Сначала установите SQL категорий/);
await db.exec('rollback');
await assert.rejects(db.exec(categoriesUpgrade),/Сначала установите SQL корректировок/);
await db.exec('rollback');
await db.exec(adjustmentsUpgrade);await db.exec(adjustmentsUpgrade);
await login(1);
assert.deepEqual(await rpc('wallet_list'),beforeAdjustmentWallets.map(w=>({...w,opening_available:false})));
assert.deepEqual(await rpc('wallet_adjustments'),[]);
const adjust = (wid,kind,expected,target,id=randomUUID(),title='Тест сверки') =>
  rpc('wallet_adjust',[id,wid,kind,expected,target,title]);
const fresh = await wallet('personal','Новые наличные','cash');
assert.equal((await walletFrom(fresh.id)).opening_available,true);
assert.equal((await walletFrom(oldEmpty.id)).opening_available,false);
await assert.rejects(adjust(oldEmpty.id,'opening','0','10'),{code:'PT409'});
await assert.rejects(adjust(sharedWallet.id,'reconcile','61','82'),{code:'42501'});
await assert.rejects(adjust(randomUUID(),'reconcile','0','82'),{code:'42501'});
await assert.rejects(adjust(fresh.id,'opening','1','10'),{code:'22023'});
await assert.rejects(adjust(fresh.id,'move','0','10'),{code:'22023'});
await assert.rejects(adjust(fresh.id,'reconcile','0','10',null),{code:'22023'});
await assert.rejects(adjust(fresh.id,'reconcile','0','10',randomUUID(),'x'.repeat(151)),{code:'22023'});
for (const value of ['+1','-0','01',' 1','1 ','1e2','1.0','١',null,'9'.repeat(31)]) {
  await assert.rejects(adjust(fresh.id,'opening','0',value),{code:'22023'});
  await assert.rejects(adjust(fresh.id,'reconcile',value,'0'),{code:'22023'});
}
await assert.rejects(db.exec('select * from we_private.wallet_guards'),{code:'42501'});
await assert.rejects(db.exec('select * from we_private.wallet_adjustments'),{code:'42501'});
await assert.rejects(db.exec("select we_private.wallet_touch('{}',false)"),{code:'42501'});

const openingId = randomUUID();
const openingEvent = await adjust(fresh.id,'opening','0','1300',openingId,' Наличные до журнала ');
assert.equal(openingEvent.id,openingId);assert.equal(openingEvent.owner,fresh.owner);
assert.equal(openingEvent.wallet_id,fresh.id);assert.equal(openingEvent.kind,'opening');
assert.equal(openingEvent.expected,'0');assert.equal(openingEvent.target,'1300');
assert.equal(openingEvent.amount,'1300');assert.equal(openingEvent.title,'Наличные до журнала');
assert.ok(Number.isFinite(Date.parse(openingEvent.created_at)));
assert.deepEqual(await adjust(fresh.id,'opening','0','1300',openingId,'Наличные до журнала'),openingEvent);
await assert.rejects(adjust(fresh.id,'opening','0','1400',openingId),{code:'PT409'});
await exact(fresh.id,1300);
assert.equal((await walletFrom(fresh.id)).opening_available,false);
assert.deepEqual(await rpc('entry_list'),beforeAdjustmentEntries);
assert.deepEqual(await rpc('transfer_list'),beforeAdjustmentTransfers);

const cashZero = await adjust(fresh.id,'reconcile','1300','0');
assert.equal(cashZero.amount,'-1300');await exact(fresh.id,0);
await assert.rejects(adjust(fresh.id,'opening','0','1'),{code:'PT409'});
await archive(fresh.id);
assert.deepEqual(await adjust(fresh.id,'opening','0','1300',openingId,'Наличные до журнала'),openingEvent);
await assert.rejects(adjust(fresh.id,'reconcile','0','2'),{code:'42501'});
await archive(fresh.id,false);
const boundary = await wallet('personal','Точная граница');
const maxAmount = '9'.repeat(30);
const minAmount = '-'+maxAmount;
assert.equal((await adjust(boundary.id,'opening','0',minAmount)).amount,minAmount);
const bigEvent = await adjust(boundary.id,'reconcile',minAmount,maxAmount);
assert.equal(bigEvent.amount,String(2n*BigInt(maxAmount)));
assert.equal(bigEvent.amount.length,31);
await exact(boundary.id,maxAmount);
assert.equal((await adjust(boundary.id,'reconcile',maxAmount,minAmount)).amount,String(-2n*BigInt(maxAmount)));
await exact(boundary.id,minAmount);
const zero = await wallet('personal','Явный ноль');
const zeroId = randomUUID();
const zeroOpening = await adjust(zero.id,'opening','0','0',zeroId);
assert.equal(zeroOpening.amount,'0');
assert.deepEqual(await adjust(zero.id,'opening','0','0',zeroId),zeroOpening);
await assert.rejects(adjust(zero.id,'opening','0','0'),{code:'PT409'});
const blank = await wallet('personal','Не тронутый');
await archive(blank.id);
assert.equal((await walletFrom(blank.id)).opening_available,false);
await archive(blank.id,false);
assert.equal((await walletFrom(blank.id)).opening_available,true);

// Normal and legacy writers, trash/restore, relink/unlink and both transfer legs refresh the guard.
const tracked = await wallet('personal','Проверка старых клиентов');
const reLinked = await wallet('personal','После перепривязки');
const trackedEntry = await linked('personal',tracked.id,30,'income');
assert.equal((await walletFrom(tracked.id)).opening_available,false);
await assert.rejects(adjust(tracked.id,'reconcile','0','10'),{code:'PT409'});
assert.equal((await save('personal',trackedEntry.id,40)).wallet_id,tracked.id);
await assert.rejects(adjust(tracked.id,'reconcile','30','10'),{code:'PT409'});
await rpc('entry_to_trash',[trackedEntry.id]);
await assert.rejects(adjust(tracked.id,'reconcile','40','10'),{code:'PT409'});
await assert.rejects(adjust(tracked.id,'opening','0','10'),{code:'PT409'});
await rpc('entry_restore',[trackedEntry.id]);
await assert.rejects(adjust(tracked.id,'reconcile','0','10'),{code:'PT409'});
await linked('personal',reLinked.id,40,'income',trackedEntry.id);
await assert.rejects(adjust(tracked.id,'reconcile','40','10'),{code:'PT409'});
await assert.rejects(adjust(reLinked.id,'reconcile','0','10'),{code:'PT409'});
await linked('personal',null,40,'income',trackedEntry.id);
await exact(reLinked.id,0);
await assert.rejects(adjust(reLinked.id,'opening','0','10'),{code:'PT409'});
const legA = await wallet('personal','Перевод со счёта');
const legB = await wallet('personal','Перевод на счёт');
await move(legA.id,legB.id,25);
assert.equal((await walletFrom(legA.id)).opening_available,false);
assert.equal((await walletFrom(legB.id)).opening_available,false);
await assert.rejects(adjust(legA.id,'reconcile','0','10'),{code:'PT409'});
await assert.rejects(adjust(legB.id,'reconcile','0','10'),{code:'PT409'});
await exact(legA.id,-25);await exact(legB.id,25);
const afterActivity = await adjust(legB.id,'reconcile','25','-8');
assert.equal(afterActivity.amount,'-33');await exact(legB.id,-8);
assert.equal((await adjust(oldEmpty.id,'reconcile','0','7')).amount,'7');
await assert.rejects(adjust(oldEmpty.id,'reconcile','0','21'),{code:'PT409'});

// Rollback preserves both opening eligibility and this wallet's balance.
await db.exec('begin');
await adjust(blank.id,'opening','0','8');
await exact(blank.id,8);
await db.exec('rollback');
await exact(blank.id,0);
assert.equal((await walletFrom(blank.id)).opening_available,true);
assert.ok((await rpc('wallet_adjustments')).some(a=>a.id===openingId));
await login(6);
assert.deepEqual(await rpc('wallet_adjustments'),[]);
await assert.rejects(adjust(fresh.id,'opening','0','1300',openingId,'Наличные до журнала'),{code:'42501'});
await login(5);
await assert.rejects(rpc('wallet_adjustments'),{code:'42501'});
await assert.rejects(adjust(fresh.id,'reconcile','0','2'),{code:'42501'});
await db.exec('reset role; set role anon');
await assert.rejects(rpc('wallet_adjustments'),{code:'42501'});
await assert.rejects(adjust(fresh.id,'reconcile','0','2'),{code:'42501'});

// Older transfer setup cannot replace the adjustment-aware balance view; new setup replays safely.
await db.exec('reset role');
await assert.rejects(db.exec(transfersUpgrade),/Корректировки остатков уже установлены/);
await db.exec('rollback');await db.exec(adjustmentsUpgrade);
await login(1);
await exact(legB.id,-8);
assert.ok((await rpc('wallet_adjustments')).some(a=>a.id===openingId));
assert.equal((await walletFrom(tracked.id)).opening_available,false);
assert.equal((await walletFrom(blank.id)).opening_available,true);

// Categories are opt-in: existing active and trashed rows do not acquire a category on upgrade.
await login(1);
const oldCategoriesEntries = await rpc('entry_list');
const oldCategoriesWallets = await rpc('wallet_list');
const formerTrash = await save('personal');
await rpc('entry_to_trash',[formerTrash.id]);
const oldTrashCategories = await rpc('entry_trash');
await db.exec('reset role');await db.exec(categoriesUpgrade);await db.exec(categoriesUpgrade);
await login(1);
assert.deepEqual(await rpc('category_list'),[]);
assert.deepEqual(await rpc('entry_list'),oldCategoriesEntries.map(e=>({...e,category_id:null})));
assert.deepEqual(await rpc('entry_trash'),oldTrashCategories.map(e=>({...e,category_id:null})));
assert.deepEqual(await rpc('wallet_list'),oldCategoriesWallets);
const category = (scope,kind,name,id=null)=>rpc('category_save',[id,scope,kind,name]);
const archiveCategory = (id,on=true)=>rpc('category_set_archived',[id,on]);
const detailed = (scope,kind,wid,cid,amount=10,id=null)=>rpc('entry_save_with_category',[
  id,'2026-02-01',amount,kind,'Тест категорий',scope,wid,cid,
]);
const oldSave = (scope,kind,id,amount)=>rpc('entry_save',[id,'2026-02-01',amount,kind,'Старая вкладка',scope]);
const olderWalletSave = (scope,kind,id,amount,wid)=>rpc('entry_save_with_wallet',[
  id,'2026-02-01',amount,kind,'Вкладка со счетами',scope,wid,
]);
const personalExpense = await category('personal','expense',' Дом ');
const personalIncome = await category('personal','income','Работа');
assert.equal((await category('personal','expense','Дом',personalExpense.id)).id,personalExpense.id);
assert.equal((await rpc('category_list')).length,2);
assert.equal(personalExpense.name,'Дом');
assert.equal(personalExpense.pair_id,undefined);
await assert.rejects(category('personal','expense',' '.repeat(5)),{code:'22023'});
await assert.rejects(category('personal','expense','я'.repeat(49)),{code:'22023'});
await assert.rejects(category('personal','transfer','Другое'),{code:'22023'});
await assert.rejects(category(null,'income','Другое'),{code:'22023'});
await assert.rejects(category('personal','income','Не меняем вид',personalExpense.id),{code:'42501'});
await assert.rejects(category('shared','expense','Не меняем область',personalExpense.id),{code:'42501'});
await assert.rejects(archiveCategory(personalExpense.id,null),{code:'22023'});
await assert.rejects(db.exec('select * from we_private.categories'),{code:'42501'});

const firstCategoryWallet = await wallet('personal','Счёт с категорией');
const secondCategoryWallet = await wallet('personal','Другой счёт с категорией');
await assert.rejects(detailed('personal','income',firstCategoryWallet.id,personalExpense.id),{code:'42501'});
await assert.rejects(detailed('shared','expense',null,personalExpense.id),{code:'42501'});
await assert.rejects(detailed('personal','expense',firstCategoryWallet.id,randomUUID()),{code:'42501'});
const categorised = await detailed('personal','expense',firstCategoryWallet.id,personalExpense.id,25);
assert.equal(categorised.category_id,personalExpense.id);
assert.equal(categorised.wallet_id,firstCategoryWallet.id);
assert.equal(categorised.owner,personalExpense.owner);
await exact(firstCategoryWallet.id,-25);
await exact(secondCategoryWallet.id,0);
await assert.rejects(detailed('personal','expense',secondCategoryWallet.id,personalIncome.id,80,categorised.id),
  {code:'42501'});
assert.deepEqual((await rpc('entry_list')).find(e=>e.id===categorised.id),categorised);
await exact(firstCategoryWallet.id,-25);await exact(secondCategoryWallet.id,0);

// Compatibility: old writers still keep a valid category, wallet/category changes never split across writes.
let item = await oldSave('personal','expense',categorised.id,30);
assert.equal(item.category_id,personalExpense.id);
assert.equal(item.wallet_id,firstCategoryWallet.id);
await assert.rejects(oldSave('personal','income',categorised.id,30),{code:'42501'});
await assert.rejects(oldSave('shared','expense',categorised.id,30),{code:'42501'});
await assert.rejects(olderWalletSave('personal','income',categorised.id,30,secondCategoryWallet.id),{code:'42501'});
await assert.rejects(olderWalletSave('shared','expense',categorised.id,30,sharedWallet.id),{code:'42501'});
item = await olderWalletSave('personal','expense',categorised.id,31,secondCategoryWallet.id);
assert.equal(item.category_id,personalExpense.id);
assert.equal(item.wallet_id,secondCategoryWallet.id);
await exact(firstCategoryWallet.id,0);await exact(secondCategoryWallet.id,-31);
item = await detailed('personal','income',firstCategoryWallet.id,personalIncome.id,82,categorised.id);
assert.equal(item.category_id,personalIncome.id);
assert.equal(item.wallet_id,firstCategoryWallet.id);
await exact(firstCategoryWallet.id,82);await exact(secondCategoryWallet.id,0);
await assert.rejects(adjust(firstCategoryWallet.id,'reconcile','0','20'),{code:'PT409'});
item = await detailed('personal','income',firstCategoryWallet.id,null,82,categorised.id);
assert.equal(item.category_id,null);
assert.equal(item.wallet_id,firstCategoryWallet.id);
assert.equal((await detailed('personal','income',null,personalIncome.id,5)).wallet_id,null);

// A verified phone partner may choose a shared expense category, but cannot administer it.
await login(4);
const groupCategory = await category('shared','expense','Семейный быт');
const hiddenCategory = await category('personal','expense','Личное название');
const groupCategoryWallet = await wallet('shared','Общий счёт для категорий');
await login(6);
assert.deepEqual(await rpc('category_list'),[groupCategory]);
await assert.rejects(category('shared','expense','Не своё',groupCategory.id),{code:'42501'});
await assert.rejects(archiveCategory(groupCategory.id),{code:'42501'});
await assert.rejects(detailed('personal','expense',null,hiddenCategory.id),{code:'42501'});
await assert.rejects(detailed('shared','income',groupCategoryWallet.id,groupCategory.id),{code:'42501'});
const groupItem = await detailed('shared','expense',groupCategoryWallet.id,groupCategory.id,19);
await login(4);
assert.ok((await rpc('entry_list')).some(e=>e.id===groupItem.id && e.category_id===groupCategory.id));
await assert.rejects(detailed('shared','expense',groupCategoryWallet.id,groupCategory.id,21,groupItem.id),
  {code:'42501'});
await assert.rejects(rpc('entry_to_trash',[groupItem.id]),{code:'42501'});
await archiveCategory(groupCategory.id);
const firstArchived = (await rpc('category_list')).find(c=>c.id===groupCategory.id).archived_at;
assert.ok(firstArchived);
await archiveCategory(groupCategory.id);
assert.equal((await rpc('category_list')).find(c=>c.id===groupCategory.id).archived_at,firstArchived);
await assert.rejects(category('shared','expense','Нельзя менять архивную',groupCategory.id),{code:'42501'});
await login(6);
await assert.rejects(detailed('shared','expense',groupCategoryWallet.id,groupCategory.id,20),{code:'42501'});
assert.equal((await detailed('shared','expense',groupCategoryWallet.id,groupCategory.id,21,groupItem.id))
  .category_id,groupCategory.id);
await exact(groupCategoryWallet.id,-21);
await rpc('entry_to_trash',[groupItem.id]);
const trashedCategory = (await rpc('entry_trash')).find(e=>e.id===groupItem.id);
assert.equal(trashedCategory.category_id,groupCategory.id);
assert.equal(trashedCategory.wallet_id,groupCategoryWallet.id);
await exact(groupCategoryWallet.id,0);
await login(4);
assert.ok(!(await rpc('entry_list')).some(e=>e.id===groupItem.id));
assert.ok(!(await rpc('entry_trash')).some(e=>e.id===groupItem.id));
await assert.rejects(rpc('entry_restore',[groupItem.id]),{code:'42501'});
await login(6);
await rpc('entry_restore',[groupItem.id]);
await exact(groupCategoryWallet.id,-21);
assert.equal((await rpc('entry_list')).find(e=>e.id===groupItem.id).category_id,groupCategory.id);
await login(4);await archiveCategory(groupCategory.id,false);
assert.equal((await rpc('category_list')).find(c=>c.id===groupCategory.id).archived_at,null);

// Calendar range, cent precision, no automatic budget/import, and one shared view across principals.
const oldBudgetEntries = await rpc('entry_list');
await db.exec('reset role');await db.exec(budgetsUpgrade);
await login(4);
const feb = '2028-02', budgetList = (month=feb) => rpc('budget_list',[month]);
const findBudget = async (id,month=feb) => (await budgetList(month)).find(c=>c.category_id===id);
const saveBudget = (id,limit,expected=null,month=feb) => rpc('budget_save',[id,month,limit,expected]);
const budgetEntry = (date,amount,scope,categoryId=null,kind='expense') =>
  rpc('entry_save_with_category',[null,date,amount,kind,'Тест бюджета',scope,null,categoryId]);
assert.deepEqual(await rpc('entry_list'),oldBudgetEntries);
assert.equal((await findBudget(groupCategory.id)).limit_amount,null);
assert.equal((await findBudget(groupCategory.id,'2026-02')).spent_amount,'21');
assert.equal((await findBudget(groupCategory.id,'2026-02')).limit_amount,null);
await assert.rejects(db.exec('select * from we_private.budgets'),{code:'42501'});
for (const month of ['0000-01','2028-2','2028-13','2028-02-01','2028-02\n',null])
  await assert.rejects(budgetList(month),{code:'22023'});
assert.equal((await findBudget(groupCategory.id,'9999-12')).spent_amount,'0');
for (const amount of ['0','-1','01','1.00','1e2','9007199254740992',null])
  await assert.rejects(saveBudget(groupCategory.id,amount),{code:'22023'});
await assert.rejects(saveBudget(groupCategory.id,'100','bad'),{code:'22023'});
const groupIncomeCategory = await category('shared','income','Не расход бюджета');
await assert.rejects(saveBudget(groupIncomeCategory.id,'500'),{code:'42501'});
assert.equal(await findBudget(groupIncomeCategory.id),undefined);
await budgetEntry('2028-01-31',9000,'shared',groupCategory.id);
await budgetEntry('2028-02-01',21,'shared',groupCategory.id);
await budgetEntry('2028-03-01',1100,'shared',groupCategory.id);
await budgetEntry('2028-02-29',4100,'shared',null);
await budgetEntry('2028-02-10',5600,'shared',groupIncomeCategory.id,'income');
await budgetEntry('2028-02-29',String(large),'personal',hiddenCategory.id);
await budgetEntry('2028-02-01',String(large),'personal',hiddenCategory.id);
assert.equal((await findBudget(hiddenCategory.id)).spent_amount,String(2n*BigInt(large)));
const budgetTransferFrom = await wallet('shared','Счёт для теста лимита');
const budgetTransferTo = await wallet('shared','Второй счёт для теста лимита');
await move(budgetTransferFrom.id,budgetTransferTo.id,600,randomUUID(),'Перевод и бюджет','2028-02-15');
const budgetAdjustmentWallet = await wallet('personal','Сверка и лимит');
const budgetAdjustment = await adjust(budgetAdjustmentWallet.id,'opening','0','600');
const budgetAdjustmentMonth = budgetAdjustment.created_at.slice(0,7);
assert.equal((await findBudget(hiddenCategory.id,budgetAdjustmentMonth)).spent_amount,
  budgetAdjustmentMonth === feb ? String(2n*BigInt(large)) : '0');
assert.equal((await findBudget(groupCategory.id,'2028-01')).spent_amount,'9000');
assert.equal((await findBudget(groupCategory.id,'2028-03')).spent_amount,'1100');
assert.equal((await findBudget(groupCategory.id)).spent_amount,'21');

const sharedLimit = {category_id:groupCategory.id,limit_amount:'500'};
assert.deepEqual(await saveBudget(groupCategory.id,'500'),sharedLimit);
assert.deepEqual(await saveBudget(groupCategory.id,'500'),sharedLimit);
await assert.rejects(saveBudget(groupCategory.id,'501'),{code:'PT409'});
await assert.rejects(saveBudget(groupCategory.id,'501','500','2028-03'),{code:'PT409'});
assert.equal((await findBudget(groupCategory.id,'2028-03')).limit_amount,null);
await saveBudget(hiddenCategory.id,'1000');
const ownBudget = await findBudget(hiddenCategory.id);
assert.equal(ownBudget.limit_amount,'1000');

await login(6);
assert.equal(await findBudget(hiddenCategory.id),undefined);
await assert.rejects(saveBudget(hiddenCategory.id,'999','1000'),{code:'42501'});
await assert.rejects(saveBudget(groupCategory.id,'501','500'),{code:'42501'});
const leapExpense = await budgetEntry('2028-02-29',479,'shared',groupCategory.id);
const budgetAtLimit = await findBudget(groupCategory.id);
assert.equal(budgetAtLimit.spent_amount,'500');
await login(4);assert.deepEqual(await findBudget(groupCategory.id),budgetAtLimit);
await saveBudget(groupCategory.id,'650','500');
await saveBudget(groupCategory.id,'650','500');
await assert.rejects(saveBudget(groupCategory.id,'700','500'),{code:'PT409'});
assert.equal((await findBudget(groupCategory.id)).limit_amount,'650');

await login(6);
await rpc('entry_to_trash',[leapExpense.id]);
await login(4);
assert.equal((await findBudget(groupCategory.id)).spent_amount,'21');
await login(6);await rpc('entry_restore',[leapExpense.id]);
await login(4);
assert.equal((await findBudget(groupCategory.id)).spent_amount,'500');
await archiveCategory(groupCategory.id);
const archivedBudget = await findBudget(groupCategory.id);
assert.ok(archivedBudget.archived_at);
assert.equal(archivedBudget.limit_amount,'650');
assert.equal(archivedBudget.spent_amount,'500');
assert.equal((await findBudget(groupCategory.id,'2028-01')).spent_amount,'9000');
await assert.rejects(saveBudget(groupCategory.id,'900'),{code:'42501'});
await assert.rejects(saveBudget(groupCategory.id,'900','650'),{code:'42501'});
await assert.rejects(saveBudget(groupCategory.id,'900',null,'2028-04'),{code:'42501'});
assert.equal(await findBudget(groupCategory.id,'2028-04'),undefined);
await login(6);assert.deepEqual(await findBudget(groupCategory.id),archivedBudget);
await login(4);await archiveCategory(groupCategory.id,false);
const readyBudget = await findBudget(groupCategory.id);
await db.exec('reset role');await db.exec(budgetsUpgrade);
await login(4);assert.deepEqual(await findBudget(groupCategory.id),readyBudget);
await login(2);
assert.equal(await findBudget(groupCategory.id),undefined);
await assert.rejects(saveBudget(groupCategory.id,'700','650'),{code:'42501'});
await login(5);await assert.rejects(budgetList(),{code:'42501'});
await db.exec('reset role; set role anon');
await assert.rejects(budgetList(),{code:'42501'});
await assert.rejects(saveBudget(groupCategory.id,'700','650'),{code:'42501'});

await login(5);
await assert.rejects(rpc('category_list'),{code:'42501'});
await assert.rejects(category('personal','income','Не подтверждён'),{code:'42501'});
await assert.rejects(detailed('personal','income',null,null),{code:'42501'});
await db.exec('reset role; set role anon');
await assert.rejects(rpc('category_list'),{code:'42501'});
await assert.rejects(archiveCategory(groupCategory.id),{code:'42501'});
await assert.rejects(detailed('personal','income',null,null),{code:'42501'});

// A different pair cannot discover the original category or receive a silent reclassification.
await login(2);
const categoryPair = await rpc('pair_create');
const categoryInvite = await rpc('pair_invite');
await db.exec('reset role');
await db.query('delete from we_private.members where user_id=$1',[groupItem.owner]);
await login(6);
assert.deepEqual(await rpc('pair_join',[categoryInvite]),{id:categoryPair.id,members:2});
assert.deepEqual(await rpc('category_list'),[]);
await assert.rejects(oldSave('shared','expense',groupItem.id,61),{code:'42501'});
await assert.rejects(olderWalletSave('shared','expense',groupItem.id,61,null),{code:'42501'});
await assert.rejects(detailed('shared','expense',null,groupCategory.id,61,groupItem.id),{code:'42501'});
await login(2);
assert.deepEqual(await rpc('category_list'),[]);
assert.ok(!(await rpc('entry_list')).some(e=>e.id===groupItem.id));
await db.exec('reset role');await db.exec(categoriesUpgrade);await db.exec(adjustmentsUpgrade);
await login(4);
assert.ok((await rpc('category_list')).some(c=>c.id===groupCategory.id));
assert.equal((await rpc('entry_list')).find(e=>e.id===groupItem.id).category_id,groupCategory.id);
await exact(groupCategoryWallet.id,-21);

// The exact same availability RPC reports subsequently installed features, not row contents.
const optionalFeatures = {wallets:true,transfers:true,adjustments:true,categories:true,budgets:true,goals:false,schedules:false,purchase_plans:false,'financial-date':false,challenges:false};
assert.deepEqual(await rpc('client_features'),optionalFeatures);
await login(6);assert.deepEqual(await rpc('client_features'),optionalFeatures);
for (const i of [5,7,8,9]) {
  await login(i);await assert.rejects(rpc('client_features'),{code:'42501'});
}
await db.exec('reset role; set role anon');
await assert.rejects(rpc('client_features'),{code:'42501'});
await db.exec('reset role; revoke execute on function public.we_entry_save_with_category(uuid,date,bigint,text,text,text,uuid,uuid) from authenticated');
await login(1);
assert.deepEqual(await rpc('client_features'),{...optionalFeatures,categories:false,budgets:false});
assert.ok(Array.isArray(await rpc('entry_list')));
assert.ok(Array.isArray(await rpc('entry_trash')));
await db.exec('reset role; grant execute on function public.we_entry_save_with_category(uuid,date,bigint,text,text,text,uuid,uuid) to authenticated');
await db.exec('revoke execute on function public.we_wallet_save(uuid,text,text,text) from authenticated');
await login(1);assert.deepEqual(await rpc('client_features'),noOptionalFeatures);
await db.exec('reset role; grant execute on function public.we_wallet_save(uuid,text,text,text) to authenticated');
await login(1);assert.deepEqual(await rpc('client_features'),optionalFeatures);

await testGoalPlans({db,login,rpc});
assert.deepEqual(await rpc('client_features'),{...optionalFeatures,goals:true});
const scheduleUpgrade = readFileSync(new URL('../docs/accounts-auth-schedules.sql',import.meta.url),'utf8');
await db.exec('reset role'); await db.exec(scheduleUpgrade);
await login(2);
assert.deepEqual(await rpc('client_features'),{...optionalFeatures,goals:true,schedules:true});
await db.exec('reset role; revoke execute on function public.we_goal_set_archived(uuid,boolean,uuid) from authenticated');
await db.exec('revoke execute on function public.we_schedule_save(uuid,text,text,text,text,date,text,boolean,uuid) from authenticated');
await login(2);
assert.deepEqual(await rpc('client_features'),optionalFeatures);
await db.exec('reset role; grant execute on function public.we_goal_set_archived(uuid,boolean,uuid) to authenticated');
await db.exec('grant execute on function public.we_schedule_save(uuid,text,text,text,text,date,text,boolean,uuid) to authenticated');
await db.exec('revoke execute on function public.we_wallet_save(uuid,text,text,text) from authenticated');
await login(2);
assert.deepEqual(await rpc('client_features'),{...noOptionalFeatures,goals:true,schedules:true});
await db.exec('reset role; grant execute on function public.we_wallet_save(uuid,text,text,text) to authenticated');
const challengeUpgrade = readFileSync(new URL('../docs/accounts-auth-challenges.sql',import.meta.url),'utf8');
const purchaseUpgrade = readFileSync(new URL('../docs/accounts-auth-purchase-plans.sql',import.meta.url),'utf8');
const dateUpgrade = readFileSync(new URL('../docs/accounts-auth-financial-date.sql',import.meta.url),'utf8');
await db.exec('reset role');
for (const upgrade of [purchaseUpgrade,challengeUpgrade,dateUpgrade]) {
  await db.exec(upgrade);
  await db.exec(upgrade);
}
const allFeatures = Object.fromEntries(Object.keys(noOptionalFeatures).map(feature => [feature,true]));
await login(2);
assert.deepEqual(await rpc('client_features'),allFeatures);
// Scoped rollout: losing any one required EXECUTE disables just its section, not any other feature.
// No feature flags are derived from populated tables or from the current user's role in a pair.
for (const [feature,signature] of [
  ['purchase_plans','public.we_purchase_plan_apply(uuid,uuid,integer,text,text,text)'],
  ['challenges','public.we_challenge_mark(uuid,date,text)'],
  ['financial-date','public.we_financial_date_list()'],
  ['financial-date','public.we_financial_date_save(uuid,text,date,text,text,uuid)'],
  ['financial-date','public.we_financial_date_note(uuid,text,text,text,uuid)'],
  ['financial-date','public.we_financial_date_cancel(uuid,text,uuid)']
]) {
  await db.exec(`reset role; revoke execute on function ${signature} from authenticated`);
  await login(2);
  assert.deepEqual(await rpc('client_features'),{...allFeatures,[feature]:false});
  assert.ok(Array.isArray(await rpc('entry_list')));
  await db.exec(`reset role; grant execute on function ${signature} to authenticated`);
}
await login(2);
assert.deepEqual(await rpc('client_features'),allFeatures);
console.log('PASS');await db.close();
