// Месячные лимиты раздельного журнала. Данные и итог расхода приходят только с сервера.
import { ic } from '../icons.js';
import '../lib/profile-icons.js';
import { signedKopecks } from './secureWalletBalances.js';
import { walletBalance } from './secureWallets.js';

const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;');
const validMonth = m => /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(m) && !m.startsWith('0000');
const months = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
const monthLabel = m => months[Number(m.slice(5))-1] + ' ' + m.slice(0,4);
const max = 9007199254740991n;
const canonicalAmount = v => typeof v === 'string' && /^(?:0|[1-9][0-9]*)$/.test(v);

export function stepBudgetMonth(month, step) {
  if (typeof month !== 'string' || !validMonth(month) || (step !== -1 && step !== 1)) return null;
  const offset = Number(month.slice(0,4))*12 + Number(month.slice(5))-1 + step;
  if (offset < 12 || offset >= 10000*12) return null;
  return String(Math.floor(offset/12)).padStart(4,'0') + '-' + String(offset%12+1).padStart(2,'0');
}

export function budgetLimit(value) {
  const text = String(value ?? '').trim();
  if (!/^\d/.test(text)) return null;
  const amount = signedKopecks(text);
  return amount && BigInt(amount) > 0n && BigInt(amount) <= max ? amount : null;
}

export function budgetStatus(limit, spent) {
  if (limit === null) return {text:'Лимит не задан',over:false};
  const rest = BigInt(limit)-BigInt(spent);
  if (rest === 0n) return {text:'Лимит исчерпан',over:false};
  return rest < 0n ? {text:'Превышение на ' + walletBalance(String(-rest)),over:true}
    : {text:'Осталось ' + walletBalance(String(rest)),over:false};
}

async function budgetRpc(rpc,name,args) {
  try { return await rpc(name,args); }
  catch (error) {
    if (error?.status !== 404) throw error;
    throw Object.assign(Error('Бюджеты пока не подключены. Попросите администратора обновить SQL для отдельных аккаунтов.'), {status:404});
  }
}

export function createBudgetScreen({root,rpc,render,today,userId,canShare,backLabel = () => 'К операциям'}) {
  let rows = null, scope = 'personal', month;
  const focus = (selector) => root.querySelector(selector)?.focus();
  const editable = c => c && !c.archived_at && c.owner === userId();
  const row = c => {
    const status = budgetStatus(c.limit_amount,c.spent_amount);
    const action = c.limit_amount === null ? 'Задать лимит' : 'Изменить лимит';
    return `<article class="sa-budget-record"><div class="sa-budget-values"><div><b>${esc(c.name)}</b>
      ${c.archived_at ? '<small>Категория в архиве</small>' : ''}</div>
      <p><span class="sr-only">Потрачено:</span> <b>${walletBalance(c.spent_amount)}</b>${c.limit_amount === null ? ''
        : ' <span aria-hidden="true">/</span> <span class="sr-only">Лимит:</span> ' + walletBalance(c.limit_amount)}</p></div>
      <div class="sa-budget-result"><p ${status.over ? 'class="sa-budget-over"' : ''}>${status.text}</p>
      ${editable(c) ? `<button class="linkbtn sa-ledger-link" data-act="budget-edit" data-id="${esc(c.category_id)}" aria-label="${action}: ${esc(c.name)}">${action}${ic('right')}</button>`
        : c.scope === 'shared' && !c.archived_at ? '<small>Лимит меняет автор категории.</small>' : ''}</div></article>`;
  };

  function dashboard(notice = '') {
    const list = rows?.filter(c => c.scope === scope);
    render(`<section class="sa-budget-overview" aria-labelledby="sa-budgets-title"><div class="sa-ledger-heading">
      <button class="back sa-ledger-icon" data-act="budget-back" aria-label="${esc(backLabel())}" title="${esc(backLabel())}">${ic('left')}</button>
      <h2 id="sa-budgets-title" tabindex="-1">Бюджеты</h2>
      <button class="sa-ledger-icon" data-act="budget-refresh" aria-label="Обновить" title="Обновить">${ic('refresh')}</button></div>
      <div class="seg sa-tabs sa-budget-scopes" role="group" aria-label="Область бюджетов">
        <button data-act="budget-personal" aria-pressed="${scope === 'personal'}">Личные</button>
        <button data-act="budget-shared" aria-pressed="${scope === 'shared'}">Общие</button></div>
      <div class="month sa-budget-month" role="group" aria-label="Месяц бюджета">
        <button data-act="budget-prev" aria-label="Предыдущий месяц" ${stepBudgetMonth(month,-1) ? '' : 'disabled'}>${ic('left')}</button>
        <time id="sa-budget-month" datetime="${month}" tabindex="-1">${monthLabel(month)}</time>
        <button data-act="budget-next" aria-label="Следующий месяц" ${stepBudgetMonth(month,1) ? '' : 'disabled'}>${ic('right')}</button></div>
      <p>${scope === 'shared' ? 'Общие лимиты и расходы видят оба участника.' : 'Личные лимиты и расходы видите только вы.'}
        Учитываются расходы с категорией за месяц. Остатки не меняются.</p>
      ${!list ? '' : list.length ? `<div class="sa-budget-list-label"><b>Категории</b><span>Потрачено / лимит</span></div>
        <div class="list sa-budget-list" role="group" aria-label="Расходные категории">${list.map(row).join('')}</div>`
        : scope === 'shared' && !canShare() ? '<p>Сначала создайте пару во вкладке «Общие» журнала.</p>'
        : '<p>Нет расходных категорий для этого месяца. Добавьте категорию расходов в разделе «Категории».</p>'}
      </section>`,notice);
  }

  async function load(notice = '', target = '#sa-budgets-title') {
    rows = null;
    dashboard('Загружаем бюджеты…');
    const list = await budgetRpc(rpc,'budget_list',{p_month:month});
    if (!Array.isArray(list)) throw Error('Не удалось загрузить бюджеты. Попробуйте ещё раз.');
    const visible = list.filter(c => c && (c.scope === 'shared' && canShare() || c.scope === 'personal' && c.owner === userId()));
    if (visible.some(c => typeof c.category_id !== 'string' || typeof c.name !== 'string' || !canonicalAmount(c.spent_amount)
        || (c.limit_amount !== null && (!canonicalAmount(c.limit_amount) || c.limit_amount === '0' || BigInt(c.limit_amount) > max)))) {
      throw Error('Не удалось загрузить бюджеты. Попробуйте ещё раз.');
    }
    rows = visible;
    dashboard(notice);
    focus(target);
  }

  function editor(c) {
    const amount = BigInt(c.limit_amount ?? '0');
    const value = c.limit_amount === null ? '' : amount/100n + ',' + String(amount%100n).padStart(2,'0');
    render(`<section aria-labelledby="sa-budget-editor-title"><h2 id="sa-budget-editor-title">${c.limit_amount === null ? 'Новый лимит' : 'Изменить лимит'}</h2>
      <p>${esc(c.name)} · ${monthLabel(month)} · ${scope === 'shared' ? 'Общий' : 'Личный'}</p>
      <p>Потрачено: ${walletBalance(c.spent_amount)}. Лимит не меняет остатки и не переносится на следующий месяц.</p>
      <form data-form="budget-save" data-id="${esc(c.category_id)}">
        <label>Месячный лимит, ₽<input name="limit" inputmode="decimal" maxlength="24" required value="${value}"></label>
        <button data-main>Сохранить лимит</button><button type="button" data-act="budget-cancel">Отмена</button>
      </form></section>`);
    focus('[name=limit]');
  }

  const category = id => rows?.find(c => c.category_id === id && c.scope === scope);
  async function action(act,id) {
    if (act === 'budget-refresh') return load();
    if (act === 'budget-prev' || act === 'budget-next') {
      const next = stepBudgetMonth(month,act === 'budget-prev' ? -1 : 1);
      if (next) { month = next; return load('', '#sa-budget-month'); }
    }
    if (act === 'budget-personal' || act === 'budget-shared') {
      scope = act === 'budget-personal' ? 'personal' : 'shared';
      if (!rows) return load('',`[data-act=${act}]`);
      dashboard();
      return focus(`[data-act=${act}]`);
    }
    if (act === 'budget-cancel') { dashboard(); return focus('#sa-budgets-title'); }
    const c = category(id);
    if (act === 'budget-edit' && editable(c)) editor(c);
  }

  async function save(form,values) {
    const c = category(form.dataset.id);
    if (!editable(c)) throw Error('Категория недоступна. Обновите список бюджетов.');
    const limit = budgetLimit(values.limit);
    if (!limit) throw Error('Введите положительную сумму, не больше двух знаков после запятой.');
    let result;
    try {
      result = await budgetRpc(rpc,'budget_save',{
        p_category_id:c.category_id,p_month:month,p_limit:limit,p_expected:c.limit_amount,
      });
    } catch (error) {
      if (error?.status === 409)
        return load('Лимит уже изменили. Проверьте сумму перед повторным сохранением.', '[role=status]');
      if (!error?.status || error.status >= 500)
        throw Error('Сохранение не подтверждено. Повторите с той же суммой или обновите список бюджетов.');
      throw error;
    }
    if (result?.category_id !== c.category_id || result?.limit_amount !== limit)
      throw Error('Сохранение не подтверждено. Обновите список бюджетов.');
    try { await load('Месячный лимит сохранён.', '[role=status]'); }
    catch { throw Object.assign(Error('Месячный лимит сохранён, но список не обновился. Нажмите «Обновить».'), {budgetRecorded:true}); }
  }

  return {open(originalScope) {
    month = today().slice(0,7);
    scope = originalScope === 'shared' ? 'shared' : 'personal';
    return load();
  },action,save,reset:() => { rows = null; scope = 'personal'; month = undefined; }};
}
