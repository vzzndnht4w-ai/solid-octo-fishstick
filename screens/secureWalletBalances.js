// Корректировки отдельного журнала. Все расчёты здесь выполняются в копейках, без Number.
const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;');
const timestamp = new Intl.DateTimeFormat('ru-RU', {dateStyle:'short',timeStyle:'short'});
const canonicalBalance = value => typeof value === 'string' && /^(?:0|-?[1-9]\d{0,29})$/.test(value);

export function signedKopecks(value, negative = false) {
  const match = /^([+−-]?)(\d{1,30})(?:[,.](\d{1,2}))?$/.exec(String(value ?? '').replace(/\s/g,''));
  if (!match || negative && match[1] === '+') return null;
  const amount = BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2,'0'));
  if (String(amount).length > 30) return null;
  return String(negative || match[1] === '-' || match[1] === '−' ? -amount : amount);
}

export const balanceDelta = (expected, target) => String(BigInt(target) - BigInt(expected));

export function isBalanceWallet(w, userId) {
  return w?.scope === 'personal' && w.owner === userId && !w.archived_at &&
    typeof w.opening_available === 'boolean' && canonicalBalance(w.balance);
}

function amountValue(value) {
  const amount = BigInt(value);
  const magnitude = amount < 0n ? -amount : amount;
  const cents = magnitude % 100n;
  return String(magnitude / 100n) + (cents ? ',' + String(cents).padStart(2,'0') : '');
}

export function createWalletBalanceScreen({root, rpc, render, formatBalance, userId, wallets, refresh, showWallets}) {
  let editing = null, draft = null;
  const focus = selector => root.querySelector(selector)?.focus();
  const wallet = (id,kind) => wallets().find(w => w.id === id && isBalanceWallet(w,userId()) &&
    (kind !== 'opening' || w.opening_available));
  const historyWallet = id => wallets().find(w => w.id === id && w.scope === 'personal' && w.owner === userId());
  const deltaText = amount => (/^[1-9]\d*$/.test(amount) ? '+' : '') + formatBalance(amount);
  const kindText = kind => kind === 'opening' ? 'Начальный остаток' : 'Сверка остатка';

  async function balanceRpc(name, args) {
    try { return await rpc(name, args); }
    catch (error) {
      if (error?.status !== 404) throw error;
      throw Object.assign(Error('Корректировки пока не подключены. Попросите администратора обновить SQL для отдельных аккаунтов.'), {status:404});
    }
  }

  function input(w, kind, before = {}) {
    editing = {id:w.id,name:w.name,expected:w.balance,kind};
    draft = null;
    const target = before.p_target;
    render(`<section aria-labelledby="sa-balance-title"><h2 id="sa-balance-title">${kindText(kind)}</h2>
      <p>${esc(w.name)} · Текущий остаток: ${formatBalance(w.balance)}</p>
      <p>Корректировка не входит в доходы и расходы.</p>
      <form data-form="wallet-balance-review">
      <label>Фактический остаток, ₽<input name="actual" inputmode="decimal" required value="${target === undefined ? '' : amountValue(target)}"></label>
      <label class="sa-balance-sign"><input type="checkbox" name="negative" ${target?.startsWith('-') ? 'checked' : ''}>Отрицательный остаток</label>
      <label>Комментарий (необязательно)<input name="title" maxlength="150" value="${esc(before.p_title)}"></label>
      <button data-main>Проверить остаток</button><button type="button" data-act="wallet-balance-cancel">Отмена</button></form></section>`);
    focus('[name=actual]');
  }

  function preview() {
    const {params, name, retry} = draft;
    const delta = balanceDelta(params.p_expected,params.p_target);
    const opening = params.p_kind === 'opening';
    render(`<section aria-labelledby="sa-balance-preview"><h2 id="sa-balance-preview" tabindex="-1">${retry ? 'Запись не подтверждена' : opening ? 'Подтвердите начальный остаток' : 'Подтвердите корректировку'}</h2>
      <p>${esc(name)}</p><dl class="sa-balance-preview">
      <div class="sa-row"><dt>Текущий остаток</dt><dd>${formatBalance(params.p_expected)}</dd></div>
      <div class="sa-row"><dt>Фактический остаток</dt><dd>${formatBalance(params.p_target)}</dd></div>
      <div class="sa-row"><dt>Корректировка</dt><dd>${deltaText(delta)}</dd></div></dl>
      <p>Доходы и расходы не изменятся.${opening ? ' Начальный остаток записывается один раз.' : ''}</p>
      ${retry ? '<p>Повтор без дубликата доступен, пока эта страница открыта. После закрытия сначала проверьте историю корректировок.</p>' : ''}
      <form data-form="wallet-balance-confirm">
      <button data-main>${retry ? 'Повторить запись' : opening ? 'Записать начальный остаток' : 'Записать корректировку'}</button>
      ${retry ? '<button type="button" data-act="wallet-balance-history">К истории корректировок</button>'
        : '<button type="button" data-act="wallet-balance-edit">Изменить сумму</button><button type="button" data-act="wallet-balance-cancel">Отмена</button>'}</form></section>`);
    focus('#sa-balance-preview');
  }

  function review(values) {
    if (!editing || draft?.retry) return;
    const target = signedKopecks(values.actual,values.negative === 'on');
    if (target === null) throw Error('Укажите остаток с точностью до копеек.');
    const title = values.title?.trim() ?? '';
    if (title.length > 150) throw Error('Сократите комментарий до 150 символов.');
    if (target === editing.expected && editing.kind !== 'opening') {
      root.querySelector('[role=status]').textContent = 'Остаток уже совпадает. Корректировка не нужна.';
      focus('[role=status]');
      return;
    }
    draft = {name:editing.name,retry:false,params:{p_id:crypto.randomUUID(),p_wallet_id:editing.id,p_kind:editing.kind,
      p_expected:editing.expected,p_target:target,p_title:title}};
    preview();
  }

  function historyPage(items, notice = '') {
    const rows = items?.map(a => {
      const dt = new Date(a.created_at);
      const when = Number.isFinite(+dt) ? `<time datetime="${esc(a.created_at)}">${esc(timestamp.format(dt))}</time>` : '';
      return `<article><div class="sa-row"><b>${kindText(a.kind)}</b><b>${deltaText(a.amount)}</b></div>
        <small>${esc(historyWallet(a.wallet_id)?.name)}${when ? ' · ' + when : ''}</small>
        <p>${formatBalance(a.expected)} → ${formatBalance(a.target)}</p>${a.title ? `<p>${esc(a.title)}</p>` : ''}</article>`;
    }).join('');
    render(`<section aria-labelledby="sa-balance-history-title"><div class="sa-row">
      <h2 id="sa-balance-history-title" tabindex="-1">Корректировки остатков</h2><button data-act="wallet-balance-history">Обновить</button></div>
      <p>Это история ваших личных счетов. Корректировки не входят в доходы и расходы.</p>
      ${draft?.retry ? '<button data-main data-act="wallet-balance-resume">Продолжить запись остатка</button>' : ''}
      ${rows ?? ''}${rows === '' ? '<p>Корректировок пока нет.</p>' : ''}</section>`, notice);
  }

  async function history() {
    historyPage(null,'Загружаем корректировки…');
    const [list] = await Promise.all([balanceRpc('wallet_adjustments'),refresh()]);
    if (!Array.isArray(list)) throw Error('Не удалось загрузить корректировки. Попробуйте ещё раз.');
    const visible = list.filter(a => a && a.owner === userId() && historyWallet(a.wallet_id) && ['opening','reconcile'].includes(a.kind));
    const pending = draft?.retry && draft.params;
    const found = pending && visible.some(a => a.id === pending.p_id &&
      ['wallet_id','kind','expected','target','title'].every(key => (a[key] ?? '') === pending['p_'+key]));
    if (found) draft = editing = null;
    historyPage(visible, found ? 'Корректировка уже записана. Доходы и расходы не изменились.' : '');
    focus(found ? '[role=status]' : '#sa-balance-history-title');
  }

  async function stale(params) {
    draft = editing = null;
    try { await refresh(); }
    catch (error) {
      showWallets();
      throw Error('Остаток изменился. Не удалось его обновить. Сначала обновите список счетов.', {cause:error});
    }
    const current = wallet(params.p_wallet_id,params.p_kind);
    if (!current) {
      showWallets();
      throw Error('Счёт изменился. Это действие больше недоступно.');
    }
    input(current,params.p_kind,params);
    throw Error('Остаток изменился. Проверьте сумму и подтвердите заново.');
  }

  async function commit() {
    if (!draft) return;
    const {params} = draft;
    root.querySelector('[role=status]').textContent = 'Записываем остаток…';
    try {
      const saved = await balanceRpc('wallet_adjust', params);
      if (saved?.id !== params.p_id || saved.target !== params.p_target) throw Error('Сервер не подтвердил запись.');
    } catch (error) {
      if (error?.status === 409) return stale(params);
      if ([400,401,403,404,422].includes(error?.status)) {
        draft = null;
        const w = wallet(params.p_wallet_id,params.p_kind);
        if (w && error.status !== 404) input(w,params.p_kind,params);
        else showWallets();
        throw error;
      }
      draft.retry = true;
      preview();
      throw Error('Не удалось подтвердить запись. Повторите запись: будет отправлен тот же запрос.');
    }
    draft = editing = null;
    const notice = params.p_kind === 'opening' ? 'Начальный остаток записан.' : 'Корректировка записана. Доходы и расходы не изменились.';
    try { await refresh(); showWallets(notice); }
    catch (error) {
      showWallets();
      throw Object.assign(Error('Корректировка записана, но список не обновился. Нажмите «Обновить».', {cause:error}), {balanceRecorded:true});
    }
  }

  async function action(act,id) {
    if (act === 'wallet-balance-history') return history();
    if (act === 'wallet-balance-cancel') {
      if (!draft?.retry) draft = editing = null;
      showWallets();
      return;
    }
    if (draft?.retry) return preview();
    if (act === 'wallet-balance-edit' && draft) {
      const {params} = draft;
      const w = wallet(params.p_wallet_id,params.p_kind);
      if (!w) throw Error('Счёт больше недоступен. Обновите список.');
      return input(w,params.p_kind,params);
    }
    if (act !== 'wallet-balance-opening' && act !== 'wallet-balance-reconcile') return;
    const kind = act === 'wallet-balance-opening' ? 'opening' : 'reconcile';
    await refresh();
    const w = wallet(id,kind);
    if (!w) { showWallets(); throw Error('Счёт или действие больше недоступны.'); }
    input(w,kind);
  }
  return {action,review,commit,hasPending:() => Boolean(draft?.retry),reset:() => { editing = draft = null; }};
}
