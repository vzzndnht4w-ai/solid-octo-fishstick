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
const walletsUpgrade = readFileSync(new URL('../docs/accounts-auth-wallets.sql',import.meta.url),'utf8');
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
await db.exec(trashUpgrade);
await login(6);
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

console.log('PASS');await db.close();
