// Отдельный журнал: цели пока являются планами. Здесь нет резервирования или переводов.
const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;');
const validTarget = value => typeof value === 'string' && value === value.trim() && /^[1-9][0-9]{0,17}$/.test(value);
export function goalTarget(input) {
  const match = /^(\d{1,16})(?:[,.](\d{1,2}))?$/.exec(String(input ?? '').trim());
  if (!match) return null;
  const amount = String(BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2,'0')));
  return validTarget(amount) ? amount : null;
}
export function goalInput(value) {
  if (!validTarget(value)) return '';
  const n = BigInt(value), whole = n/100n, cents = n%100n;
  return whole + (cents ? ',' + String(cents).padStart(2,'0') : '');
}
const formatTarget = value => {
  const [whole,cents] = goalInput(value).split(',');
  return BigInt(whole).toLocaleString('ru-RU') + (cents ? ',' + cents : '') + ' ₽';
};

export function createGoalScreen({root,rpc,render,userId,canShare}) {
  let goals = null, scope = 'personal';
  const focus = selector => root.querySelector(selector)?.focus();
  function show(notice = '') {
    const list = goals?.filter(g => g.scope === scope) ?? [];
    const row = g => `<article><b>${esc(g.name)}</b><p>Цель: ${formatTarget(g.target)}</p>
      <small>${g.owner === userId() ? 'Вы' : 'Партнёр'}${g.deadline ? ' · До '+esc(g.deadline) : ''}</small>
      ${g.owner !== userId() ? '' : g.archived
        ? `<button data-act="goal-restore" data-id="${esc(g.id)}" aria-label="Из архива: ${esc(g.name)}">Из архива</button>`
        : `<div class="sa-row"><button data-act="goal-edit" data-id="${esc(g.id)}" aria-label="Изменить цель: ${esc(g.name)}">Изменить</button>
          <button data-act="goal-archive" data-id="${esc(g.id)}" aria-label="В архив: ${esc(g.name)}">В архив</button></div>`}</article>`;
    const archived = list.filter(g => g.archived);
    render(`<section aria-labelledby="sa-goals-title"><div class="sa-row"><h2 id="sa-goals-title" tabindex="-1">Цели накопления</h2>
      <button data-act="goal-refresh">Обновить</button></div><button data-act="goal-back">К планам</button>
      <div class="sa-tabs" role="group" aria-label="Область целей">
        <button data-act="goal-personal" aria-pressed="${scope==='personal'}">Личные</button>
        <button data-act="goal-shared" aria-pressed="${scope==='shared'}">Общие</button></div>
      <p>${scope === 'personal' ? 'Личные цели видите только вы.' : 'Общие цели видны участникам пары.'}
        Это план: деньги не резервируются и остатки не меняются.</p>
      ${scope === 'shared' && !canShare() ? '<p>Сначала создайте пару во вкладке «Общие» журнала.</p>' : goals ?
        '<button data-main data-act="goal-new">Новая цель</button>' +
        (list.filter(g => !g.archived).map(row).join('') || '<p>Активных целей пока нет.</p>') : ''}</section>
      ${archived.length ? `<section aria-label="Архив целей"><h2>Архив целей</h2>${archived.map(row).join('')}</section>` : ''}`,notice);
  }
  function unavailable(saved = '') {
    goals = null;
    show((saved ? saved + ' ' : '') + 'Цели пока не подключены. Попросите администратора обновить SQL отдельных аккаунтов.');
    focus('[role=status]');
  }
  async function load(saved = '',current = () => true) {
    goals = null;
    show(saved || 'Загружаем цели…');
    if (!saved) focus('#sa-goals-title');
    try {
      const records = await rpc('goal_list');
      if (!current()) return;
      if (!Array.isArray(records)) throw Error('Не удалось прочитать список целей.');
      goals = records.filter(g => g && validTarget(g.target) &&
        (g.scope === 'shared' && canShare() || g.scope === 'personal' && g.owner === userId()));
      show(saved);
      focus('#sa-goals-title');
    } catch (e) {
      if (!current()) return;
      if (e?.status === 404) return unavailable(saved);
      if (saved && e?.status === 401) throw Object.assign(e,{goalRecorded:saved + ' '});
      if (!saved) throw e;
      show(saved + ' Список не обновился. Нажмите «Обновить».');
    }
  }
  function editor(g) {
    render(`<section><h2>${g ? 'Изменить цель' : 'Новая цель'}</h2><form data-form="goal-save" data-id="${esc(g?.id)}">
      <label>Название цели<input name="name" maxlength="40" required value="${esc(g?.name)}"></label>
      <label>Целевая сумма, ₽<input name="target" required inputmode="decimal" value="${esc(goalInput(g?.target))}"></label>
      <label>К какому сроку (необязательно)<input name="deadline" type="date" min="0001-01-01" max="9999-12-31" value="${esc(g?.deadline)}"></label>
      <button data-main>Сохранить цель</button><button type="button" data-act="goal-cancel">Отмена</button></form></section>`);
    focus('[name=name]');
  }
  const own = id => goals?.find(g => g.id === id && g.scope === scope && g.owner === userId());
  async function action(act,id,current) {
    if (act === 'goal-refresh') return load('',current);
    if (act === 'goal-personal' || act === 'goal-shared') {
      scope = act.slice(5);
      if (!goals) return load('',current);
      show(); focus(`[data-act=${act}]`); return;
    }
    if (act === 'goal-cancel') { show(); focus('#sa-goals-title'); return; }
    if (!goals) return;
    if (act === 'goal-new' && (scope === 'personal' || canShare())) return editor();
    const g = own(id);
    if (!g) return;
    if (act === 'goal-edit' && !g.archived) return editor(g);
    if (act !== 'goal-archive' && act !== 'goal-restore') return;
    const archive = act === 'goal-archive';
    if (archive === g.archived) return;
    await rpc('goal_set_archived',{p_id:g.id,p_archived:archive,p_expected:g.revision});
    return load(archive ? 'Цель в архиве.' : 'Цель возвращена из архива.');
  }
  async function save(form,values) {
    const previous = own(form.dataset.id);
    if (!goals || form.dataset.id && (!previous || previous.archived))
      throw Error('Цель недоступна. Обновите список.');
    const name = values.name?.trim(), target = goalTarget(values.target);
    if (!name || [...name].length > 40 || !target) throw Error('Проверьте название и сумму цели. Укажите сумму с точностью до копейки.');
    await rpc('goal_save',{p_id:previous?.id ?? (form.dataset.newId ||= crypto.randomUUID()),
      p_scope:scope,p_name:name,p_target:target,p_deadline:values.deadline || null,p_expected:previous?.revision ?? null});
    return load('Цель сохранена.');
  }
  return {open:(start,current) => { scope = start === 'shared' ? 'shared' : 'personal'; return load('',current); },
    action,save,unavailable,reset:() => { goals = null; scope = 'personal'; }};
}
