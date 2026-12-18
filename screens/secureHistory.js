// Фильтруем только снимок авторизованного журнала. Поисковый текст не отправляется.
const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;');
const SEARCH_PAGE = 60;
const UNLINKED = '@unlinked';
const words = text => String(text ?? '').normalize('NFKC').toLocaleLowerCase('ru').replaceAll('ё','е').trim();
const byName = new Intl.Collator('ru', {sensitivity:'base'});

export function historyEntries(entries, scope, userId, canShare) {
  if (!userId || !(scope === 'personal' || scope === 'shared' && canShare)) return [];
  return entries.filter(t => t?.scope === scope && !t.deleted_at && (scope === 'shared' || t.owner === userId));
}

export function filterHistory(entries, {query,kind,from,to,wallet,category} = {}) {
  const tokens = words(query).split(/\s+/).filter(Boolean);
  const matches = (id, value) => !value || (value === UNLINKED ? !id : value === id);
  return entries.filter(t =>
    (!kind || t.kind === kind) && (!from || t.date >= from) && (!to || t.date <= to) &&
    matches(t.wallet_id,wallet) && matches(t.category_id,category) &&
    (!tokens.length || tokens.every(token => words(t.title).includes(token))));
}

export function historyOptions(entities, entries, key, scope, userId) {
  const linked = new Set(entries.map(t => t[key]).filter(Boolean));
  const result = new Map();
  for (const entity of entities ?? []) {
    if (entity?.scope !== scope || (scope === 'personal' && entity.owner !== userId)
        || !linked.has(entity.id) || typeof entity.name !== 'string') continue;
    result.set(entity.id,{ id:entity.id, name:entity.name, archived:Boolean(entity.archived_at) });
  }
  return [...result.values()].sort((a,b) => byName.compare(a.name,b.name) || a.id.localeCompare(b.id));
}

function options(items) {
  return items.map(({id,name,archived}) =>
    `<option value="${esc(id)}">${esc(name)}${archived ? ' · В архиве' : ''}</option>`).join('');
}

export function mountHistory({root,render,entries,scope,userId,wallets,categories,row}) {
  render(`<section aria-labelledby="sa-history-title">
    <div class="sa-row"><h2 id="sa-history-title" tabindex="-1">Поиск операций</h2><button type="button" data-act="history-back">К списку операций</button></div>
    <p id="sa-history-hint">По загруженным операциям: ${scope === 'shared' ? 'общим' : 'личным'}. Переводы и корректировки остатков находятся в разделе «Счета».</p>
    <p data-history-metadata aria-live="polite" hidden></p>
    <form data-history-form aria-describedby="sa-history-hint">
      <label>Название операции<input name="query" type="search" maxlength="150" autocomplete="off"></label>
      <div class="sa-history-dates"><label>С даты<input name="from" type="date"></label><label>По дату<input name="to" type="date"></label></div>
      <label><span id="sa-history-kind-label">Тип</span><select aria-labelledby="sa-history-kind-label" name="kind"><option value="">Все типы</option><option value="expense">Расходы</option><option value="income">Доходы</option></select></label>
      <label><span id="sa-history-wallet-label">Счёт</span><select aria-labelledby="sa-history-wallet-label" name="wallet"><option value="">Все счета</option><option value="${UNLINKED}">Без счёта</option></select></label>
      <label><span id="sa-history-category-label">Категория</span><select aria-labelledby="sa-history-category-label" name="category"><option value="">Все категории</option><option value="${UNLINKED}">Без категории</option></select></label>
      <p data-history-error role="alert" tabindex="-1"></p>
      <div class="sa-head-actions"><button data-main>Найти</button><button type="button" data-history-clear>Сбросить фильтры</button></div>
    </form>
    <p data-history-count role="status" aria-atomic="true"></p><div data-history-results class="sa-history-results"></div>
    <button type="button" data-history-more hidden>Показать ещё</button>
  </section>`);
  const query = selector => root.querySelector(selector);
  const form = query('[data-history-form]');
  const error = query('[data-history-error]');
  const count = query('[data-history-count]');
  const output = query('[data-history-results]');
  const more = query('[data-history-more]');
  let results = entries, shown = 0;
  function showNext() {
    const next = results.slice(shown, shown + SEARCH_PAGE);
    if (next.length) output.insertAdjacentHTML('beforeend',next.map(row).join(''));
    shown += next.length;
    more.hidden = shown >= results.length;
    count.textContent = results.length
      ? `Найдено: ${results.length}. Показано: ${shown}.`
      : entries.length ? 'Ничего не найдено. Измените или сбросьте фильтры.' : 'Загруженных операций пока нет.';
  }
  function apply(filters = {}) {
    error.textContent = '';
    if (filters.from && filters.to && filters.from > filters.to) {
      error.textContent = 'Дата начала должна быть не позже даты окончания.';
      error.focus();
      return;
    }
    results = filterHistory(entries,filters);
    shown = 0;
    output.replaceChildren();
    showNext();
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    event.stopPropagation();
    apply(Object.fromEntries(new FormData(form)));
  });
  query('[data-history-clear]').onclick = () => { form.reset(); apply(); form.elements.query.focus(); };
  more.onclick = () => {
    const firstNew = shown;
    showNext();
    const item = output.children[firstNew];
    if (item) { item.tabIndex = -1; item.focus(); }
  };
  apply();
  query('#sa-history-title').focus();
  // Только справочники уже связанных записей. Пока они загружаются, поиск работает.
  const meta = query('[data-history-metadata]');
  const fields = [['wallet','wallet_id',wallets], ['category','category_id',categories]]
    .filter(([,key]) => entries.some(t => t[key]));
  let pending = fields.length, missing = 0;
  if (pending) {
    meta.hidden = false;
    meta.textContent = 'Загружаем названия счетов и категорий…';
  }
  for (const [field,key,load] of fields) {
    void (async () => {
      try {
        const items = await load();
        if (form.isConnected) form.elements.namedItem(field).insertAdjacentHTML('beforeend',
          options(historyOptions(items,entries,key,scope,userId)));
      } catch {
        missing++;
      } finally {
        if (--pending === 0 && form.isConnected) {
          meta.textContent = missing ? 'Часть названий счетов или категорий недоступна. Остальные фильтры работают.' : '';
          meta.hidden = !missing;
        }
      }
    })();
  }
}
