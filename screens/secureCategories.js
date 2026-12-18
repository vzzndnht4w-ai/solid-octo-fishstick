// Категории отдельного журнала: ссылки на записи не зависят от прежнего локального режима.
const KINDS = Object.freeze({expense:'Расход',income:'Доход'});
const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;');

async function categoryRpc(rpc, name, args) {
  try { return await rpc(name, args); }
  catch (error) {
    if (error?.status !== 404) throw error;
    throw Object.assign(Error('Категории пока не подключены. Попросите администратора обновить SQL для отдельных аккаунтов.'), {status:404});
  }
}

export async function fetchCategories(rpc, userId) {
  const list = await categoryRpc(rpc,'category_list');
  if (!Array.isArray(list)) throw Error('Не удалось загрузить категории. Попробуйте ещё раз.');
  return list.filter(c => c && Object.hasOwn(KINDS,c.kind) &&
    (c.scope === 'shared' || c.scope === 'personal' && c.owner === userId));
}

export function categoryField(categories, scope, kind, entry, selected) {
  const original = entry?.kind === kind ? entry.category_id : null;
  if (!categories) return entry?.category_id
    ? original
      ? '<p>Список категорий недоступен. Текущая категория сохранится.</p>'
      : '<p>Чтобы сменить тип этой операции, сначала загрузите список категорий.</p>'
    : '';
  const usable = categories.filter(c => c.scope === scope && c.kind === kind && !c.archived_at);
  const linked = original && categories.find(c => c.id === original && c.scope === scope && c.kind === kind);
  const current = selected ?? original ?? '';
  const keep = original && !usable.some(c => c.id === original)
    ? `<option value="${esc(original)}" ${current === original ? 'selected' : ''}>${linked ? esc(linked.name) + ' · В архиве' : 'Текущая категория'}</option>` : '';
  const changed = Boolean(entry?.category_id && entry.kind !== kind && !current);
  return `<label>Категория<select name="category_id" ${changed ? 'aria-describedby="sa-category-change"' : ''}>
    <option value="">Без категории</option>${keep}${usable.map(c => `<option value="${esc(c.id)}" ${c.id === current ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    ${changed ? '<p id="sa-category-change">Для нового типа выберите другую категорию или оставьте «Без категории».</p>' : ''}`;
}

// Обе ссылки записываются одним RPC. Для записей без категории остаётся прежний маршрут.
export function categorizedEntryRequest(params, values, previous) {
  const old = previous?.category_id ?? null;
  if (old && values.category_id === undefined && previous.kind !== params.p_kind)
    throw Error('Чтобы сменить тип этой операции, сначала загрузите список категорий.');
  const category = values.category_id === undefined ? old : values.category_id || null;
  if (!category && !old) return null;
  const wallet = values.wallet_id === undefined ? previous?.wallet_id ?? null : values.wallet_id || null;
  return ['entry_save_with_category',{...params,p_wallet_id:wallet,p_category_id:category}];
}

export function createCategoryScreen({root,rpc,render,userId,canShare}) {
  let categories = null, scope = 'personal';
  const focus = selector => root.querySelector(selector)?.focus();

  function row(c) {
    const own = c.owner === userId();
    return `<article><b>${esc(c.name)}</b><small>${KINDS[c.kind]} · ${own ? 'Вы' : 'Партнёр'}</small>
      ${own ? `<div class="sa-row">${c.archived_at ? `<button data-act="category-unarchive" data-id="${esc(c.id)}" aria-label="Из архива: ${esc(c.name)}">Из архива</button>`
        : `<button data-act="category-edit" data-id="${esc(c.id)}" aria-label="Изменить категорию: ${esc(c.name)}">Изменить</button>
          <button data-act="category-archive" data-id="${esc(c.id)}" aria-label="В архив: ${esc(c.name)}">В архив</button>`}</div>` : ''}</article>`;
  }
  function dashboard(notice = '') {
    const list = categories?.filter(c => c.scope === scope) ?? [];
    const active = list.filter(c => !c.archived_at), archived = list.filter(c => c.archived_at);
    const section = (title, items) => `<section><h2>${title}</h2>${items.map(row).join('') || '<p>Категорий пока нет.</p>'}</section>`;
    const canManageScope = scope === 'personal' || canShare();
    render(`<section aria-labelledby="sa-categories-title"><div class="sa-row">
      <h2 id="sa-categories-title" tabindex="-1">Категории</h2><button data-act="category-refresh">Обновить</button></div>
      <button data-act="category-back">К операциям</button>
      <div class="sa-tabs" role="group" aria-label="Область категорий">
      <button data-act="category-personal" aria-pressed="${scope === 'personal'}" ${categories ? '' : 'disabled'}>Личные</button>
      <button data-act="category-shared" aria-pressed="${scope === 'shared'}" ${categories ? '' : 'disabled'}>Общие</button></div>
      ${scope === 'personal' ? '<p>Личные категории видите только вы.</p>' : '<p>Общие категории доступны обоим участникам пары.</p>'}
      ${categories ? canManageScope ? '<button data-main data-act="category-new">Добавить категорию</button>'
        : '<p>Сначала создайте пару во вкладке «Общие» журнала.</p>' : ''}</section>
      ${categories && canManageScope ? section('Расходы',active.filter(c => c.kind === 'expense')) +
        section('Доходы',active.filter(c => c.kind === 'income')) + (archived.length ? section('Архив категорий',archived) : '') : ''}`, notice);
  }
  async function load(notice = '') {
    categories = null;
    dashboard('Загружаем категории…');
    categories = await fetchCategories(rpc,userId());
    dashboard(notice);
    focus(notice ? '[role=status]' : '#sa-categories-title');
  }
  function open(originalScope) {
    scope = originalScope === 'shared' ? 'shared' : 'personal';
    return load();
  }
  function editor(c) {
    render(`<section aria-labelledby="sa-category-editor-title"><h2 id="sa-category-editor-title">${c ? 'Изменить категорию' : 'Новая категория'}</h2>
      <p>${scope === 'shared' ? 'Общая категория' : 'Личная категория'}${c ? ' · ' + KINDS[c.kind] : ''}</p>
      <form data-form="category-save" data-id="${esc(c?.id)}">
      <label>Название категории<input name="name" maxlength="48" required value="${esc(c?.name)}"></label>
      ${c ? '' : '<label>Тип категории<select name="kind"><option value="expense">Расход</option><option value="income">Доход</option></select></label>'}
      <button data-main>Сохранить категорию</button><button type="button" data-act="category-cancel">Отмена</button></form></section>`);
    focus('[name=name]');
  }
  const ownCategory = id => categories?.find(c => c.id === id && c.scope === scope && c.owner === userId());
  async function action(act,id) {
    if (act === 'category-refresh') return load();
    if (!categories) return;
    if (act === 'category-personal' || act === 'category-shared') {
      scope = act === 'category-shared' ? 'shared' : 'personal';
      dashboard();
      focus(`[data-act=${act}]`);
      return;
    }
    if (act === 'category-cancel') { dashboard(); focus('#sa-categories-title'); return; }
    if (act === 'category-new' && (scope === 'personal' || canShare())) return editor();
    const item = ownCategory(id);
    if (!item) return;
    if (act === 'category-edit') { if (!item.archived_at) editor(item); return; }
    const archiving = act === 'category-archive';
    if (!archiving && act !== 'category-unarchive' || archiving === Boolean(item.archived_at)) return;
    if (archiving && !confirm(`Убрать «${item.name}» в архив? В прежних операциях категория останется.`)) return;
    await categoryRpc(rpc,'category_set_archived',{p_id:item.id,p_archived:archiving});
    await load(archiving ? 'Категория в архиве. Прежние операции не изменились.' : 'Категория возвращена из архива.');
  }
  async function save(form,values) {
    const existing = ownCategory(form.dataset.id);
    if (!categories || form.dataset.id && (!existing || existing.archived_at))
      throw Error('Категория недоступна. Обновите список.');
    const name = values.name?.trim(), kind = existing?.kind ?? values.kind;
    if (!name || name.length > 48 || !Object.hasOwn(KINDS,kind)) throw Error('Укажите название и тип категории.');
    await categoryRpc(rpc,'category_save',{
      p_id:existing?.id ?? (form.dataset.newId ||= crypto.randomUUID()),
      p_scope:scope,p_kind:kind,p_name:name,
    });
    await load('Категория сохранена.');
  }
  return {open,action,save,reset:() => { categories = null; scope = 'personal'; }};
}
