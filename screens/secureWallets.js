// Только данные авторизованного журнала. Этот экран не связывается со старым хранилищем.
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
    throw Object.assign(Error('Счета пока не подключены. Попросите администратора обновить SQL для отдельных аккаунтов.'), {status:404});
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

export function createWalletScreen({root, rpc, render, userId, canShare}) {
  let wallets = null;
  const focus = selector => root.querySelector(selector)?.focus();

  function row(w) {
    const own = w.owner === userId(), kind = KINDS[w.kind] || 'Счёт';
    const meta = `${w.scope === 'shared' ? 'Общий' : 'Личный'} · ${kind}${own ? '' : ' · Партнёр'}`;
    return `<article><div class="sa-row"><b>${esc(w.name)}</b><b>${walletBalance(w.balance)}</b></div>
      <small>${meta}</small>${own ? `<div class="sa-row">${w.archived_at ? `<button data-act="wallet-unarchive" data-id="${esc(w.id)}" aria-label="Из архива: ${esc(w.name)}">Из архива</button>`
        : `<button data-act="wallet-edit" data-id="${esc(w.id)}" aria-label="Изменить счёт: ${esc(w.name)}">Изменить</button>
          <button data-act="wallet-archive" data-id="${esc(w.id)}" aria-label="В архив: ${esc(w.name)}">В архив</button>`}</div>` : ''}</article>`;
  }
  function dashboard(notice = '') {
    const active = wallets?.filter(w => !w.archived_at) ?? [];
    const archived = wallets?.filter(w => w.archived_at) ?? [];
    const section = (title, items, empty) => `<section><h2>${title}</h2>${items.map(row).join('') || `<p>${empty}</p>`}</section>`;
    render(`<section aria-labelledby="sa-wallets-title"><div class="sa-row">
      <h2 id="sa-wallets-title" tabindex="-1">Счета и кошельки</h2><button data-act="wallet-refresh">Обновить</button></div>
      <p>Остаток счёта меняют только операции, в которых он выбран.</p>
      ${wallets ? '<button data-main data-act="wallet-new">Добавить счёт</button>' : ''}</section>
      ${wallets ? section('Личные счета', active.filter(w => w.scope === 'personal'), 'Личных счетов пока нет.') +
        section('Общие счета', active.filter(w => w.scope === 'shared'), canShare() ? 'Общих счетов пока нет.' : 'Сначала создайте пару во вкладке «Общие».') +
        (archived.length ? section('Архив счетов', archived, '') : '') : ''}`, notice);
  }
  async function load(notice = '') {
    wallets = null;
    dashboard('Загружаем счета…');
    wallets = await fetchWallets(rpc, userId());
    dashboard(notice);
    focus(notice ? '[role=status]' : '#sa-wallets-title');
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
      <button data-main>Сохранить счёт</button><button type="button" data-act="wallet-cancel">Отмена</button></form></section>`);
    focus('[name=name]');
  }
  const ownWallet = id => wallets?.find(w => w.id === id && w.owner === userId());
  async function action(act, id) {
    if (act === 'wallets' || act === 'wallet-refresh') return load();
    if (act === 'wallet-cancel') { dashboard(); focus('#sa-wallets-title'); return; }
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
  return {action, save, reset: () => { wallets = null; }};
}
