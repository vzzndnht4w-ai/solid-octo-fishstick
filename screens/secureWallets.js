// Только данные авторизованного журнала. Этот экран не связывается со старым хранилищем.
import { parseMoney } from '../ledger.js';
import { ic } from '../icons.js';
import '../lib/profile-icons.js';
import { createWalletBalanceScreen, isBalanceWallet } from './secureWalletBalances.js';
const KINDS = Object.freeze({cash:'Наличные', card:'Карта', other:'Другой счёт'});
const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const integers = new Intl.NumberFormat('ru-RU');

export function walletBalance(value) {
  if (typeof value !== 'string' || !/^-?\d+$/.test(value)) return '—';
  const amount = BigInt(value), absolute = amount < 0n ? -amount : amount;
  const pennies = absolute % 100n;
  return `${amount < 0n ? '−' : ''}${integers.format(absolute / 100n)}${pennies ? ',' + String(pennies).padStart(2, '0') : ''}\u00a0₽`;
}

async function walletRpc(rpc, name, args) {
  try { return await rpc(name, args); }
  catch (error) {
    if (error?.status !== 404) throw error;
    const feature = name.startsWith('transfer_') ? 'Переводы' : 'Счета';
    throw Object.assign(Error(`${feature} пока не подключены. Попросите администратора обновить SQL для отдельных аккаунтов.`), {status:404});
  }
}

export async function fetchWallets(rpc, userId) {
  const list = await walletRpc(rpc, 'wallet_list');
  if (!Array.isArray(list)) throw Error('Не удалось загрузить счета. Попробуйте ещё раз.');
  return list.filter(w => w?.scope === 'shared' || (w?.scope === 'personal' && w.owner === userId));
}

export function walletField(wallets, scope, current) {
  if (!wallets) return current ? '<p>Список счетов недоступен. Текущая привязка сохранится.</p>' : '';
  const usable = wallets.filter(w => w.scope === scope && !w.archived_at);
  const linked = current && wallets.find(w => w.id === current && w.scope === scope);
  const keep = current && !usable.some(w => w.id === current);
  const existing = keep ? `<option value="${esc(current)}" selected>${linked ? esc(linked.name) + ' · В архиве' : 'Текущий счёт'}</option>` : '';
  return `<label>Счёт<select name="wallet_id"><option value="">Без счёта</option>
    ${existing}${usable.map(w => `<option value="${esc(w.id)}" ${w.id === current ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select></label>`;
}

// Для операции без счёта сохраняем совместимость со старой схемой. Привязка и отвязка
// требуют нового атомарного RPC; при его ошибке нельзя повторять сохранение старым способом.
export function entryRequest(params, choice, current) {
  const wallet = choice === undefined ? current ?? null : choice || null;
  return wallet || current
    ? ['entry_save_with_wallet', {...params, p_wallet_id:wallet}]
    : ['entry_save', params];
}

export function createWalletScreen({root, rpc, render, today, userId, canShare, canFeature}) {
  let wallets = null, transfers = null, pendingTransfer = null;
  const focus = selector => root.querySelector(selector)?.focus();
  async function refreshWallets(current = () => true) {
    wallets = null;
    const records = await fetchWallets(rpc, userId());
    if (current()) wallets = records;
  }
  function showWallets(notice = '') {
    dashboard(notice);
    focus(notice ? '[role=status]' : '#sa-wallets-title');
  }
  const balance = createWalletBalanceScreen({
    root,rpc,render,formatBalance:walletBalance,userId,wallets:() => wallets ?? [],refresh:refreshWallets,showWallets,
  });

  function row(w) {
    const own = w.owner === userId(), kind = KINDS[w.kind] || 'Счёт';
    const meta = `${w.scope === 'shared' ? 'Общий' : 'Личный'} · ${kind}${own ? '' : ' · Партнёр'}`;
    const adjust = w.opening_available ? 'Задать начальный остаток' : 'Сверить остаток';
    const balanceAction = canFeature('adjustments') && isBalanceWallet(w,userId()) ? `<button class="chip" data-feature="adjustments" data-act="wallet-balance-${w.opening_available ? 'opening' : 'reconcile'}" data-id="${esc(w.id)}" aria-label="${adjust}: ${esc(w.name)}">${w.opening_available ? adjust : 'Сверить'}</button>` : '';
    return `<article class="sa-wallet-record"><div class="sa-wallet-line"><div><b>${esc(w.name)}</b><small>${meta}</small></div>
      <b class="sa-wallet-sum">${walletBalance(w.balance)}</b></div>
      ${own ? `<div class="chips sa-wallet-record-actions">${w.archived_at ? `<button class="chip" data-act="wallet-unarchive" data-feature="wallets" data-id="${esc(w.id)}" aria-label="Из архива: ${esc(w.name)}">Из архива</button>`
        : `<button class="chip" data-act="wallet-edit" data-feature="wallets" data-id="${esc(w.id)}" aria-label="Изменить счёт: ${esc(w.name)}">Изменить</button>
          ${balanceAction}<button class="chip" data-act="wallet-archive" data-feature="wallets" data-id="${esc(w.id)}" aria-label="В архив: ${esc(w.name)}">В архив</button>`}</div>` : ''}</article>`;
  }
  function dashboard(notice = '') {
    const active = wallets?.filter(w => !w.archived_at) ?? [];
    const archived = wallets?.filter(w => w.archived_at) ?? [];
    const hasAdjustments = canFeature('adjustments') && wallets?.some(w => w.scope === 'personal' && w.owner === userId() && typeof w.opening_available === 'boolean');
    const section = (title, items, empty) => `<section class="sa-wallet-group"><h2>${title}</h2>${items.map(row).join('') || `<p>${empty}</p>`}</section>`;
    const links = [
      wallets && canFeature('transfers') ? `<button class="linkbtn sa-ledger-link" data-act="wallet-transfers" data-feature="transfers" aria-label="Переводы между счетами">Переводы${ic('right')}</button>` : '',
      hasAdjustments ? `<button class="linkbtn sa-ledger-link" data-act="wallet-balance-history" data-feature="adjustments" aria-label="Корректировки остатков">Корректировки${ic('right')}</button>` : '',
      canFeature('adjustments') && balance.hasPending() ? '<button class="linkbtn sa-ledger-link" data-act="wallet-balance-resume" data-feature="adjustments">Продолжить запись остатка</button>' : '',
    ].join('');
    render(`<section class="sa-wallet-intro" aria-labelledby="sa-wallets-title">
      <div class="sa-ledger-heading"><h2 id="sa-wallets-title" tabindex="-1">Счета и кошельки</h2>
      <button class="sa-ledger-icon" data-act="wallet-refresh" data-feature="wallets" aria-label="Обновить" title="Обновить">${ic('refresh')}</button></div>
      <p>Остатки по счетам, не итог журнала.</p>
      ${wallets || links ? `<div class="sa-wallet-tools">
        ${wallets ? `<button class="sa-wallet-add" data-main data-act="wallet-new" data-feature="wallets">${ic('plus')} Добавить счёт</button>` : ''}
        ${links ? `<div class="sa-wallet-links">${links}</div>` : ''}
      </div>` : ''}</section>
      ${wallets ? section('Личные счета', active.filter(w => w.scope === 'personal'), 'Личных счетов пока нет.') +
        section('Общие счета', active.filter(w => w.scope === 'shared'), canShare() ? 'Общих счетов пока нет.' : 'Сначала создайте пару во вкладке «Общие».') +
        (archived.length ? section('Архив счетов', archived, '') : '') : ''}`, notice);
  }
  async function load(notice = '',current = () => true) {
    wallets = null;
    dashboard('Загружаем счета…');
    if (!notice) focus('#sa-wallets-title');
    await refreshWallets(current);
    if (current()) showWallets(notice);
  }
  function editor(wallet) {
    const shared = canShare();
    render(`<section aria-labelledby="sa-wallet-editor-title"><h2 id="sa-wallet-editor-title">${wallet ? 'Изменить счёт' : 'Новый счёт'}</h2>
      <form data-form="wallet-save" data-id="${esc(wallet?.id)}">
      <label>Название счёта<input name="name" required maxlength="48" value="${esc(wallet?.name)}"></label>
      ${wallet ? `<p>${wallet.scope === 'shared' ? 'Общий счёт. Видят оба участника пары.' : 'Личный счёт. Виден только вам.'}</p>`
        : `<label>Доступ<select name="scope"><option value="personal">Личный · только вы</option><option value="shared" ${shared ? '' : 'disabled'}>Общий · оба участника пары</option></select></label>
          ${shared ? '' : '<p>Общий счёт можно создать после подключения пары.</p>'}`}
      <label>Тип счёта<select name="kind">${Object.entries(KINDS).map(([id,label]) => `<option value="${id}" ${id === (wallet?.kind ?? 'card') ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <button data-main data-feature="wallets">Сохранить счёт</button><button type="button" data-act="wallet-cancel">Отмена</button></form></section>`);
    focus('[name=name]');
  }
  const ownWallet = id => wallets?.find(w => w.id === id && w.owner === userId());
  const inScope = (wallet, scope) => wallet.scope === scope && (scope === 'shared' ? canShare() : wallet.owner === userId());
  const transferWallets = scope => ['personal','shared'].includes(scope)
    ? wallets?.filter(w => inScope(w, scope) && !w.archived_at) ?? [] : [];
  const transferAccountName = (id, scope) => wallets?.find(w => w.id === id && inScope(w, scope))?.name ?? 'Счёт';

  function transferHistory(notice = '') {
    const personal = transferWallets('personal').length >= 2, shared = transferWallets('shared').length >= 2;
    const items = transfers?.map(t => `<article><div class="sa-row"><b>${esc(t.title || 'Перевод')}</b><b>${walletBalance(String(t.amount))}</b></div>
      <small>${esc(t.date)} · ${t.scope === 'shared' ? 'Общий перевод' : 'Личный перевод'} · ${t.owner === userId() ? 'Вы' : 'Партнёр'}</small>
      <p>${esc(transferAccountName(t.from_wallet_id,t.scope))} → ${esc(transferAccountName(t.to_wallet_id,t.scope))}</p></article>`).join('');
    render(`<section aria-labelledby="sa-transfers-title"><div class="sa-row">
      <h2 id="sa-transfers-title" tabindex="-1">Переводы между счетами</h2><button data-act="wallet-transfers" data-feature="transfers">Обновить</button></div>
      <p>Это записи в журнале, не банковские переводы. Доходы и расходы не меняются.</p>
      ${pendingTransfer ? '<button data-main data-act="wallet-transfer-resume" data-feature="transfers">Продолжить запись перевода</button>'
        : transfers ? `${personal ? '<button data-main data-act="wallet-transfer-new" data-feature="transfers" data-id="personal">Записать личный перевод</button>' : ''}
          ${shared ? '<button data-main data-act="wallet-transfer-new" data-feature="transfers" data-id="shared">Записать общий перевод</button>' : ''}
          ${!personal && !shared ? '<p>Для нового перевода нужны два активных счёта в одной области.</p>' : ''}` : ''}
      ${items ?? ''}${items === '' ? '<p>Переводов пока нет.</p>' : ''}</section>`, notice);
  }
  async function loadTransfers(notice = '') {
    transfers = null;
    transferHistory(notice || 'Загружаем переводы…');
    const [list, latestWallets] = await Promise.all([walletRpc(rpc, 'transfer_list'), fetchWallets(rpc, userId())]);
    if (!Array.isArray(list)) throw Error('Не удалось загрузить переводы. Попробуйте ещё раз.');
    wallets = latestWallets;
    const readable = new Map(wallets.map(w => [w.id,w]));
    transfers = list.filter(t => {
      if (!t || !['personal','shared'].includes(t.scope) || t.scope === 'personal' && t.owner !== userId()) return false;
      const from = readable.get(t.from_wallet_id), to = readable.get(t.to_wallet_id);
      return from && to && inScope(from, t.scope) && inScope(to, t.scope);
    });
    const pending = pendingTransfer?.params;
    if (pending && transfers.some(t => t.id === pending.p_id && t.owner === userId() &&
      ['date','amount','title','from_wallet_id','to_wallet_id'].every(k => String(t[k] ?? '') === String(pending['p_'+k])))) {
      pendingTransfer = null;
      notice ||= 'Перевод уже записан. Доходы и расходы не изменились.';
    }
    transferHistory(notice);
    focus(notice ? '[role=status]' : '#sa-transfers-title');
  }

  function transferEditor(scope, old = {}) {
    const open = pendingTransfer?.params;
    if (open) {
      render(`<section aria-labelledby="sa-transfer-editor-title"><h2 id="sa-transfer-editor-title">Запись перевода не подтверждена</h2>
        <p>${esc(transferAccountName(open.p_from_wallet_id,pendingTransfer.scope))} → ${esc(transferAccountName(open.p_to_wallet_id,pendingTransfer.scope))} · ${walletBalance(String(open.p_amount))}</p>
        <p>Повтор без дубликата доступен, пока эта страница открыта. После закрытия сначала проверьте историю переводов.</p>
        <form data-form="wallet-transfer-save" data-retry="true">
        <button data-main data-feature="transfers" data-transfer-retry>Повторить запись</button><button type="button" data-act="wallet-transfers" data-feature="transfers">К истории переводов</button></form></section>`);
      focus('[data-transfer-retry]');
      return;
    }
    const available = transferWallets(scope);
    const options = selected => '<option value="">Выберите счёт</option>' +
      available.map(w => `<option value="${esc(w.id)}" ${selected === w.id ? 'selected' : ''}>${esc(w.name)}</option>`).join('');
    render(`<section aria-labelledby="sa-transfer-editor-title"><h2 id="sa-transfer-editor-title">${scope === 'shared' ? 'Общий перевод' : 'Личный перевод'}</h2>
      <p>Записываем движение между счетами. Банковский перевод не выполняется.</p>
      <form data-form="wallet-transfer-save" data-scope="${scope}">
      <label>Со счёта<select name="from_wallet_id" required>${options(old.p_from_wallet_id)}</select></label>
      <label>На счёт<select name="to_wallet_id" required>${options(old.p_to_wallet_id)}</select></label>
      <label>Сумма, ₽<input name="amount" inputmode="decimal" required value="${old.p_amount != null ? String(old.p_amount / 100).replace('.', ',') : ''}"></label>
      <label>Дата<input name="date" type="date" required value="${esc(old.p_date || today())}"></label>
      <label>Название (необязательно)<input name="title" maxlength="150" value="${esc(old.p_title)}"></label>
      <button data-main data-feature="transfers">Записать перевод</button><button type="button" data-act="wallet-transfers" data-feature="transfers">Отмена</button></form></section>`);
    focus('[name=from_wallet_id]');
  }

  async function transfer(form, values) {
    if (!pendingTransfer) {
      const scope = form.dataset.scope;
      const available = transferWallets(scope);
      const from = values.from_wallet_id, to = values.to_wallet_id;
      const amount = parseMoney(values.amount);
      const title = values.title?.trim() ?? '';
      if (from === to || !available.some(w => w.id === from) || !available.some(w => w.id === to))
        throw Error('Выберите два разных активных счёта в одной области.');
      if (!Number.isSafeInteger(amount) || amount <= 0) throw Error('Укажите положительную сумму.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(values.date) || title.length > 150) throw Error('Проверьте дату и название.');
      pendingTransfer = {scope, params:{p_id:crypto.randomUUID(), p_date:values.date, p_amount:amount,
        p_title:title, p_from_wallet_id:from, p_to_wallet_id:to}};
    }
    const {scope, params} = pendingTransfer;
    root.querySelector('[role=status]').textContent = 'Записываем перевод…';
    try {
      const result = await walletRpc(rpc, 'transfer_create', params);
      if (result?.id !== params.p_id) throw Error('Сервер не подтвердил запись.');
    } catch (error) {
      if ([400,401,403,404,409,422].includes(error?.status)) {
        pendingTransfer = null;
        if (form.dataset.retry) transferEditor(scope, params);
        throw error;
      }
      transferEditor(scope);
      throw Error('Не удалось подтвердить запись. Повторите запись: будет отправлен тот же запрос.');
    }
    pendingTransfer = null;
    try { await loadTransfers('Перевод записан. Доходы и расходы не изменились.'); }
    catch (error) {
      throw Object.assign(Error('Перевод записан, но история не обновилась. Нажмите «Обновить».', {cause:error}), {transferRecorded:true});
    }
  }
  async function action(act, id,current) {
    if (act === 'wallets' || act === 'wallet-refresh') return load('',current);
    if (act === 'wallet-cancel') return showWallets();
    if (act.startsWith('wallet-balance-')) return balance.action(act,id);
    if (act === 'wallet-transfers') return loadTransfers();
    if (act === 'wallet-transfer-resume' && pendingTransfer) return transferEditor(pendingTransfer.scope);
    if (act === 'wallet-transfer-new' && transfers && transferWallets(id).length >= 2) return transferEditor(id);
    if (!wallets) return;
    if (act === 'wallet-new') return editor();
    const wallet = ownWallet(id);
    if (!wallet) return;
    if (act === 'wallet-edit') { if (!wallet.archived_at) editor(wallet); return; }
    const archiving = act === 'wallet-archive';
    if (!archiving && act !== 'wallet-unarchive') return;
    if (archiving === Boolean(wallet.archived_at)) return;
    if (archiving && !confirm(`Убрать «${wallet.name}» в архив? Операции останутся в журнале. Из архива счёт можно вернуть.`)) return;
    await walletRpc(rpc, 'wallet_set_archived', {p_id:wallet.id, p_archived:archiving});
    await load(archiving ? 'Счёт в архиве. Операции остались в журнале.' : 'Счёт возвращён из архива.');
  }
  async function save(form, values) {
    const existing = ownWallet(form.dataset.id);
    if (!wallets || (form.dataset.id && (!existing || existing.archived_at))) throw Error('Счёт недоступен. Обновите список.');
    const scope = existing?.scope ?? values.scope;
    const name = values.name?.trim();
    if (!name || name.length > 48 || !Object.hasOwn(KINDS, values.kind)) throw Error('Укажите название и тип счёта.');
    if (scope !== 'personal' && !(scope === 'shared' && canShare())) throw Error('Для общего счёта сначала нужно создать пару.');
    await walletRpc(rpc, 'wallet_save', {
      p_id:existing?.id ?? (form.dataset.newId ||= crypto.randomUUID()),
      p_scope:scope, p_name:name, p_kind:values.kind,
    });
    await load('Счёт сохранён.');
  }
  return {action, save, transfer, reviewBalance:balance.review, commitBalance:balance.commit,
    reset: () => { wallets = transfers = pendingTransfer = null; balance.reset(); }};
}
