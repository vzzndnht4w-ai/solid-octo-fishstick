import { accountError } from '../lib/accounts.js';
import { askApproval, pairMode, needsApproval } from '../lib/pair.js';
import { renderTools, bindTools, checkTools, saveTools } from '../lib/input.js';
import { store } from '../store.js';
import { WALLETS, EXPENSE_CATEGORIES, INCOME_CATEGORIES, other, splitAmount, shareByIncome, inMonth, validate, method as methodOf, parseMoney } from '../ledger.js';
import { ic, av, esc, nameOf, feminine, catOf, money as fm, todayStr, dayLabel, $, $$ } from '../core.js';
import '../lib/tools-ui.js';
import { incomeShare, addDays, templateFromTx, templateErrors } from '../lib/tools.js';

let draft = null, error = '', tplOpen = false;
let moreOpen = false;    // раскрыт ли блок «Детали» (способ, кошелёк, доля, дата, скрытие, шаблон)
let wantFocus = false;   // форму только что открыли пустой: курсор сразу в сумму

const autoShare = (s) => (s.settings.splitByIncome ? incomeShare(s.txs, todayStr(), 3) : null);
const newDraft = (s) => ({ editId: null, shareAuto: autoShare(s) != null, revealOn: '', revealMode: 'never', type: 'expense', amount: '', person: s.viewer, category: EXPENSE_CATEGORIES[0], scope: pairMode(s) === 'separate' ? 'personal' : 'shared', paidFrom: s.viewer, method: s.settings.defaultMethod || 'card', shareMax: autoShare(s) ?? s.settings.defaultShare ?? 50, note: '', hidden: false, wallet: s.viewer, from: s.viewer, fromMethod: 'card', to: 'joint', toMethod: 'card', date: todayStr() });
const draftFrom = (t, s) => ({ ...newDraft(s), ...t, editId: t.id, person: t.person || t.from || s.viewer, amount: String(t.amount / 100).replace('.', ','), method: methodOf(t), fromMethod: methodOf(t, 'from'), toMethod: methodOf(t, 'to'), note: t.note || '', hidden: !!t.hidden, shareAuto: false, revealOn: t.revealOn || '', revealMode: t.revealOn ? 'date' : 'never' });

export const startEdit = (t, s) => { draft = draftFrom(t, s); error = ''; moreOpen = true; wantFocus = false; };
export const reset = () => { draft = null; error = ''; tplOpen = false; moreOpen = false; wantFocus = true; };
export const isEditing = () => !!(draft && draft.editId);
/** Открыть форму с заготовкой (например, из шаблона регулярного платежа). */
export const startWith = (partial, s) => { draft = { ...newDraft(s), ...partial }; if (partial.shareMax != null) draft.shareAuto = false; error = ''; tplOpen = false; moreOpen = !!draft.hidden; wantFocus = !draft.amount; };

const chips = (name, items, cur, cls = () => '') => `<div class="chips" data-chips="${name}">${items.map(([v, l]) => `<button type="button" data-v="${v}" class="chip ${cls(v)} ${String(cur) === String(v) ? 'on' : ''}" aria-pressed="${String(cur) === String(v)}">${l}</button>`).join('')}</div>`;
const personChips = (name, cur) => chips(name, ['max', 'dinara'].map((p) => [p, `${av(p, 'sm')}${esc(nameOf(p))}`]), cur, (v) => v);
const walletChips = (name, cur) => chips(name, Object.entries(WALLETS).map(([w, l]) => [w, esc(l)]), cur, (v) => v);
const methodChips = (name, cur) => chips(name, [['card', `${ic('card')} Карта`], ['cash', `${ic('cash')} Наличные`]], cur);
function accountPick(s, dr, key, owner) {
  const personal = key === 'accountId' && dr.type === 'expense' && dr.scope === 'personal';
  const options = s.accounts.filter(x => !personal || x.owner === owner);
  if (!options.length) return '';
  const label = key === 'fromAccountId' ? 'Списать со счёта' : key === 'toAccountId' ? 'Зачислить на счёт' : 'Счёт';
  return `<label class="ac-pick">${label}<select data-account-key="${key}">
    <option value="">Без привязки к счёту</option>${options.map(x =>
      `<option value="${esc(x.id)}" ${dr[key] === x.id ? 'selected' : ''}>${esc(x.name)} · ${esc(x.owner === 'joint' ? 'Общий' : nameOf(x.owner))}</option>`).join('')}
    </select></label>`;
}
const catGrid = (list, cur) => `<div class="cats" data-chips="category">${list.map((c) => { const [i, h] = catOf(c); return `<button type="button" data-v="${esc(c)}" class="catb ${cur === c ? 'on' : ''}" aria-pressed="${cur === c}" style="--h:${h}"><span class="tile" style="--h:${h}">${ic(i)}</span>${esc(c)}</button>`; }).join('')}</div>`;

const shown = {}; // положение скользящей пилюли до перерисовки: пилюля плавно переезжает на новый пункт
const slideSeg = (name, items, cur, cls = '') => {
  const to = Math.max(0, items.findIndex(([v]) => v === cur)), from = Math.max(0, items.findIndex(([v]) => v === (shown[name] ?? cur)));
  return `<div class="seg slide ${cls}" data-chips="${name}" style="--n:${items.length};--i:${from}" data-to="${to}"><i class="pill" aria-hidden="true"></i>${items.map(([v, l]) => `<button type="button" data-v="${v}" class="${cur === v ? 'on' : ''}" aria-pressed="${cur === v}">${l}</button>`).join('')}</div>`;
};

const REVEAL = [['never', 'Никогда'], ['week', 'Через неделю'], ['month', 'Через месяц'], ['date', 'К дате…']];
const revealBlock = (dr) => `<div class="reveal" role="group" aria-label="Открыть партнёру"><span class="rlab">${ic('gift')} Открыть партнёру</span><div class="chips">${REVEAL.map(([v, l]) => `<button type="button" class="chip ${dr.revealMode === v ? 'on' : ''}" data-reveal="${v}" aria-pressed="${dr.revealMode === v}">${l}</button>`).join('')}</div>${dr.revealMode === 'date' ? `<label class="sr" for="f-reveal">Дата раскрытия</label><input type="date" id="f-reveal" value="${esc(dr.revealOn)}" min="${todayStr()}">` : ''}<small class="muted">${dr.revealOn ? 'После этой даты детали увидит партнёр.' : 'Детали останутся скрытыми от партнёра.'}</small></div>`;
const tplBlock = (dr) => `<div class="tplsave">${tplOpen ? `<div class="card"><label class="l" for="f-tpl" style="margin-top:0">Название шаблона</label><input id="f-tpl" maxlength="30" placeholder="Например, Кофе" value="${esc(dr.note || (dr.type === 'income' ? '' : dr.category))}"><button type="button" class="primary" id="f-tplsave" style="margin-top:12px">Сохранить шаблон</button></div>` : `<button type="button" class="ghost" id="f-tplopen">${ic('qbolt')} Сохранить как шаблон</button>`}</div>`;

/** Строка-сводка свёрнутых «Деталей»: «Карта · платит Максим · 50/50 · Сегодня». */
function detailsSummary(dr) {
  const m = dr.method === 'cash' ? 'Наличные' : 'Карта', day = dayLabel(dr.date || todayStr());
  let parts;
  if (dr.type === 'income') parts = [m, dr.wallet === 'joint' ? 'в общий баланс' : `в кошелёк: ${nameOf(dr.wallet)}`, day];
  else if (dr.scope === 'personal') parts = [m, day];
  else parts = [m, dr.paidFrom === 'joint' ? 'из общего баланса' : `платит ${nameOf(dr.paidFrom)}`, `${dr.shareMax}/${100 - dr.shareMax}`, day];
  if (dr.hidden) parts.push('скрыто');
  return parts.join(' · ');
}

function readForm() {
  if (!draft) return;
  const g = (id) => $('#' + id);
  if (g('f-amount')) draft.amount = g('f-amount').value;
  if (g('f-note')) draft.note = g('f-note').value;
  if (g('f-date')) draft.date = g('f-date').value;
  if (g('f-hidden')) draft.hidden = g('f-hidden').checked;
  if (g('f-share')) draft.shareMax = +g('f-share').value;
  if (g('f-reveal')) draft.revealOn = g('f-reveal').value;
}

function updatePreview() {
  const lab = $('#f-sharelabel'), pv = $('#f-preview');
  readForm();
  if (!draft.editId && draft.type === 'expense') {
    $('#f-save').textContent = needsApproval(store.get(), {type:'expense',scope:draft.scope,amount:parseMoney(draft.amount)})
      ? 'Отправить на согласование' : 'Добавить расход';
  }
  if (!lab || !pv) { const d0 = $('#f-dsum'); if (d0) d0.textContent = detailsSummary(draft); return; }
  const sp = splitAmount(parseMoney(draft.amount) || 0, draft.shareMax), pf = draft.paidFrom;
  const ds = $('#f-dsum'); if (ds) ds.textContent = detailsSummary(draft);
  $('.ratios summary').textContent = draft.shareAuto ? 'По доходам за 3 месяца' : 'Другие пропорции';
  const share = (p, pct) => `<div><span>${esc(nameOf(p))} · ${pct}%</span><b>${fm(sp[p])}</b></div>`;
  lab.innerHTML = share('max', draft.shareMax) + share('dinara', 100 - draft.shareMax);
  const debtor = other(pf);
  pv.textContent = pf === 'joint'
    ? 'Платите из общего кошелька, поэтому новый долг не возникает.'
    : `${nameOf(pf)} оплачивает покупку. Доля ${nameOf(debtor)} учитывается во взаиморасчётах.`;
  $('#f-share').style.setProperty('--share', draft.shareMax + '%');
  $('#f-share').setAttribute('aria-valuetext', nameOf('max') + ' ' + draft.shareMax + '%');

}

export default {
  render(s) {
    if (!draft) draft = newDraft(s);
    const dr = draft;
    const cats = (kind, base) => [...base, ...(s.categories[kind] || [])];
    const category = list => `<details class="choose-category">
      <summary><span>Категория</span><b>${esc(dr.category)}</b>${ic('right')}</summary>
      ${catGrid(list, dr.category)}</details>`;
    let h = `<div class="addv"><div class="top">${dr.editId ? '' : `<button class="back" data-exit aria-label="Назад">${ic('left')}</button>`}<h1>${dr.editId ? 'Изменить' : 'Новая операция'}</h1>${dr.editId ? `<button class="av joint" data-cancel aria-label="Отмена">${ic('x')}</button>` : `<button class="ib scanbtn" data-scan aria-label="Сканировать QR чека">${ic('qr')}</button>`}</div>
    ${slideSeg('type', [['expense', 'Расход'], ['income', 'Доход'], ['transfer', 'Перевод']], dr.type)}
    <div class="amount"><input id="f-amount" inputmode="decimal" placeholder="0" value="${esc(dr.amount)}" aria-label="Сумма" ${error && !parseMoney(dr.amount) ? 'aria-invalid="true" aria-describedby="f-error"' : ''}><span>${esc(s.settings.currency)}</span></div>`;
    if (error) h += `<div id="f-error" role="alert" tabindex="-1" class="error">${esc(error)}</div>`;
    const note = `<label class="l" for="f-note">Заметка</label><input id="f-note" placeholder="Необязательно" value="${esc(dr.note)}">`;
    const date = `<label class="l" for="f-date">Дата</label><input type="date" id="f-date" value="${dr.date}">`;
    if (dr.type === 'transfer') {
      h += `<label class="l">Быстро</label><div class="chips"><button type="button" class="chip" data-preset="cash">${ic('cash')} Снял(а) наличные</button><button type="button" class="chip" data-preset="joint">${ic('bank')} В общий баланс</button><button type="button" class="chip" data-preset="settle">${ic('swap')} Вернул(а) долг</button></div>
      <label class="l">Откуда</label>${walletChips('from', dr.from)}<div style="height:8px"></div>${methodChips('fromMethod', dr.fromMethod)}${accountPick(s,dr,'fromAccountId',dr.from)}
      <label class="l">Куда</label>${walletChips('to', dr.to)}<div style="height:8px"></div>${methodChips('toMethod', dr.toMethod)}${accountPick(s,dr,'toAccountId',dr.to)}
      <div class="preview">Перевод в «Общий баланс» — пополнение, а не расход. Между вашими кошельками — взаиморасчёт, он гасит долг.</div>${date}${note}`;
    } else {
      // Сверху только то, что меняется почти в каждой операции; остальное — в «Деталях» со сводкой в одну строку.
      const expense = dr.type === 'expense', shared = expense && dr.scope === 'shared';
      const selector = (title, value, controls) => `<details class="choose-category">
        <summary><span>${title}</span><b>${esc(value)}</b>${ic('right')}</summary>
        <div class="pay-options">${controls}</div></details>`;
      const source = expense ? (shared ? dr.paidFrom : dr.person) : dr.wallet;
      const selected = s.accounts.find(x => x.id === dr.accountId);
      const payment = selected ? selected.name + ' · ' + (source === 'joint' ? 'Общий' : nameOf(source)) : (source === 'joint' ? 'Общий кошелёк' : nameOf(source)) + (dr.method === 'cash' ? ' · Наличные' : ' · Карта');
      const wallets = shared ? walletChips('paidFrom', source) : expense ? '' : walletChips('wallet', source);
      h += category(expense ? cats('expense', EXPENSE_CATEGORIES) : cats('income', INCOME_CATEGORIES));
      h += selector(expense ? 'Оплата' : 'Зачисление', payment,
        `<label class="l">${expense ? 'Кто платит' : 'Кто получил'}</label>${personChips('person', dr.person)}
        ${wallets ? `<label class="l">Кошелёк</label>${wallets}` : ''}
        <label class="l">Способ</label>${methodChips('method', dr.method)}${accountPick(s,dr,'accountId',source)}`);
      let more = '';
      if (expense) {
        h += selector('Покупка', shared ? 'Для двоих' : 'Личная · ' + nameOf(dr.person),
          slideSeg('scope', [['personal', 'Личная'], ['shared', 'Для двоих']], dr.scope, 'compact'));
        if (shared) h += `<section class="share-panel">
          <div class="row"><b>Доли в расходе</b><button type="button" class="linkbtn" data-share="50">Поровну</button></div>
          <div class="share-numbers" id="f-sharelabel"></div>
          <input type="range" id="f-share" min="0" max="100" step="1" value="${dr.shareMax}" aria-label="Доля ${esc(nameOf('max'))}">
          <div id="f-preview"></div>
          <details class="ratios"><summary>${dr.shareAuto ? 'По доходам за 3 месяца' : 'Другие пропорции'}</summary>
          <div class="chips"><button type="button" class="chip" data-share="60">60/40</button><button type="button" class="chip" data-share="70">70/30</button><button type="button" class="chip" data-share="income">По доходам за месяц</button></div></details></section>`;
      }
      more += `${date}<label class="switch"><span>Скрыть детали от партнёра<br><span class="muted sm">Будет видна только сумма</span></span><input type="checkbox" id="f-hidden" ${dr.hidden ? 'checked' : ''}></label>`;
      if (dr.hidden) more += revealBlock(dr);
      more += tplBlock(dr);
      h += `${note}<details class="fmore" id="f-more" ${moreOpen ? 'open' : ''}><summary><span class="fm-t">Детали</span><span class="fm-s" id="f-dsum">${esc(detailsSummary(dr))}</span>${ic('right')}</summary><div class="fm-b">${more}</div></details>`;
    }
    return h + renderTools(dr,s) + `<div class="savebar"><button class="primary" id="f-save">${dr.editId ? 'Сохранить изменения' : ({ expense: 'Добавить расход', income: 'Добавить доход', transfer: 'Перевести' })[dr.type]}</button></div></div>`;
  },
  bind(root, s, a) {
    bindTools(root,s,a,draft,readForm);
    $$('[data-account-key]',root).forEach(select => select.onchange = () => {
      readForm();
      const key = select.dataset.accountKey;
      const account = s.accounts.find(x => x.id === select.value);
      draft[key] = account?.id || null;
      if (account) {
        const ownerKey = key === 'fromAccountId' ? 'from' : key === 'toAccountId' ? 'to' : draft.type === 'income' ? 'wallet' : 'paidFrom';
        draft[ownerKey] = account.owner;
        draft[key === 'accountId' ? 'method' : ownerKey + 'Method'] = account.method;
      }
      a.render();
      const target = $('[data-account-key="' + key + '"]',root);
      if (key === 'accountId') target?.closest('details').querySelector('summary').focus({preventScroll:true});
      else target?.focus({preventScroll:true});
    });
    const exit = $('[data-exit]', root);
    if (exit) exit.onclick = () => { reset(); a.back(); };
    const setChip = (name, v) => {
      readForm(); error = ''; draft[name] = v;
      if (name === 'type') draft.fromAccountId = draft.toAccountId = draft.accountId = null;
      if (['from','fromMethod'].includes(name)) draft.fromAccountId = null;
      if (['to','toMethod'].includes(name)) draft.toAccountId = null;
      if (['paidFrom','wallet','method','person','scope'].includes(name)) draft.accountId = null;
      if (name === 'type') draft.category = v === 'income' ? (INCOME_CATEGORIES[0]) : EXPENSE_CATEGORIES[0];
      if (name === 'person') {
        if (draft.wallet !== 'joint') draft.wallet = v;
        if (draft.paidFrom !== 'joint') draft.paidFrom = v;
        draft.from = v;
      }
      if (name === 'scope' && v === 'personal') draft.paidFrom = draft.person;
      const index = [...root.querySelectorAll('.choose-category')].findIndex(el => el.open && el.querySelector('[data-chips="' + name + '"]'));
      a.render();
      if (index >= 0) {
        const panel = root.querySelectorAll('.choose-category')[index];
        if (['person','paidFrom','wallet'].includes(name)) panel.open = true;
        panel.querySelector('summary').focus({ preventScroll: true });
      }
    };
    $$('[data-chips]', root).forEach((box) => $$('button', box).forEach((b) => (b.onclick = () => setChip(box.dataset.chips, b.dataset.v))));
    $$('.seg.slide', root).forEach((el) => {
      shown[el.dataset.chips] = draft[el.dataset.chips];
      void el.offsetWidth; // зафиксировать старое положение, затем переехать на новое
      el.style.setProperty('--i', el.dataset.to);
    });
    $$('[data-preset]', root).forEach((b) => (b.onclick = () => {
      draft.fromAccountId = draft.toAccountId = null;
      readForm(); const p = draft.person || s.viewer;
      if (b.dataset.preset === 'cash') Object.assign(draft, { from: p, fromMethod: 'card', to: p, toMethod: 'cash' });
      if (b.dataset.preset === 'joint') Object.assign(draft, { from: p, fromMethod: 'card', to: 'joint', toMethod: 'card' });
      if (b.dataset.preset === 'settle') Object.assign(draft, { from: p, fromMethod: 'card', to: other(p), toMethod: 'card' });
      a.render();
    }));
    $$('[data-share]', root).forEach((b) => (b.onclick = () => {
      readForm();
      draft.shareAuto = false;
      draft.shareMax = b.dataset.share === 'income' ? shareByIncome(inMonth(s.txs, draft.date.slice(0, 7))) : +b.dataset.share;
      const r = $('#f-share'); if (r) r.value = draft.shareMax;
      updatePreview();
    }));
    const share = $('#f-share'); if (share) share.oninput = () => { draft.shareAuto = false; updatePreview(); };
    $$('[data-reveal]', root).forEach((b) => (b.onclick = () => {
      readForm(); const m = b.dataset.reveal; draft.revealMode = m;
      draft.revealOn = m === 'never' ? '' : m === 'week' ? addDays(todayStr(), 7) : m === 'month' ? addDays(todayStr(), 30) : (draft.revealOn || addDays(todayStr(), 14));
      a.render();
    }));
    const hid = $('#f-hidden', root); if (hid) hid.onchange = () => { readForm(); a.render(); };
    const to = $('#f-tplopen', root); if (to) to.onclick = () => { readForm(); tplOpen = true; a.render(); setTimeout(() => $('#f-tpl')?.focus(), 0); };
    const ts = $('#f-tplsave', root);
    if (ts) ts.onclick = () => {
      readForm();
      const title = ($('#f-tpl').value || '').trim().slice(0, 30), amount = parseMoney(draft.amount);
      if (!title) { error = 'Введите название шаблона'; a.render(); return; }
      const shared = draft.type === 'expense' && draft.scope === 'shared';
      const tpl = templateFromTx({ type: draft.type, amount, category: draft.category, scope: draft.type === 'expense' ? draft.scope : undefined, person: draft.person, paidFrom: draft.type === 'expense' ? (draft.scope === 'personal' ? draft.person : draft.paidFrom) : undefined, method: draft.method, shareMax: shared ? draft.shareMax : undefined, wallet: draft.type === 'income' ? draft.wallet : undefined, note: draft.note.trim(), hidden: draft.hidden });
      const errs = amount ? templateErrors(tpl, s.viewer) : ['Сначала укажите сумму'];
      if (errs.length) { error = errs[0]; a.render(); return; }
      a.store.mutate((x) => { x.templates.push({ id: crypto.randomUUID(), title, tpl }); });
      tplOpen = false; error = '';
      a.toast(`Шаблон «${title}» сохранён`);
    };
    const amt = $('#f-amount'); if (amt) amt.oninput = () => {
      if (error) {
        error = ''; $('#f-error', root)?.remove();
        amt.removeAttribute('aria-invalid'); amt.removeAttribute('aria-describedby');
      }
      updatePreview();
    };
    const mo = $('#f-more', root); if (mo) mo.ontoggle = () => { moreOpen = mo.open; };
    const dt = $('#f-date', root); if (dt) dt.onchange = updatePreview;
    if (wantFocus && amt && !draft.editId && !draft.amount) amt.focus({ preventScroll: true });
    if (error) {
      const field = !parseMoney(draft.amount) ? amt : $('#f-error', root);
      field.focus({ preventScroll: true });
      field.scrollIntoView({ block: 'center' });
    }
    wantFocus = false;
    updatePreview();
    const cn = $('[data-cancel]', root); if (cn) cn.onclick = () => { draft = null; a.go('feed'); };
    const sc = $('[data-scan]', root); if (sc) sc.onclick = () => { readForm(); a.go('scan'); };
    const sv = $('#f-save', root);
    if (sv) sv.onclick = () => {
      readForm();
      const amount = parseMoney(draft.amount);
      let tx = { type: draft.type, amount, date: draft.date || todayStr(), note: draft.note.trim(), hidden: draft.hidden && draft.type !== 'transfer' };
      if (tx.hidden && draft.revealOn) tx.revealOn = draft.revealOn; else if (draft.editId) tx.revealOn = null;
      if (draft.type === 'income') tx = { ...tx, person: draft.person, wallet: draft.wallet, category: draft.category, method: draft.method };
      else if (draft.type === 'expense') {
        tx = { ...tx, person: draft.person, scope: draft.scope, category: draft.category, method: draft.method, paidFrom: draft.scope === 'personal' ? draft.person : draft.paidFrom };
        if (draft.scope === 'shared') tx.shareMax = draft.shareMax;
      } else tx = { ...tx, from: draft.from, to: draft.to, fromMethod: draft.fromMethod, toMethod: draft.toMethod };
      if (draft.editId) Object.assign(tx, { accountId:null, fromAccountId:null, toAccountId:null });
      if (tx.type === 'transfer') {
        if (draft.fromAccountId) tx.fromAccountId = draft.fromAccountId;
        if (draft.toAccountId) tx.toAccountId = draft.toAccountId;
      } else if (draft.accountId) tx.accountId = draft.accountId;
      if (draft.receipt) tx.receipt = draft.receipt;   // номер чека из QR: тот же чек второй раз не добавить
      const errs = validate(tx);
      const invalidAccount = accountError(tx, s.accounts);
      if (invalidAccount) errs.push(invalidAccount);
      if (!errs.length) {
        const toolError = checkTools(tx,draft,s);
        if (toolError) errs.push(toolError);
      }
      if (draft.receipt && s.txs.some((t) => t.receipt === draft.receipt && t.id !== draft.editId)) errs.push('Этот чек уже добавлен');
      if (errs.length) { error = errs[0]; a.render(); return; }
      try {
        if (!draft.editId && askApproval(a,tx)) {
          reset(); a.go('pair'); a.toast('Покупка отправлена на согласование'); return;
        }
        if (!saveTools(tx,draft,s,a)) {
          a.store.atomic(st => {
            if (draft.editId) {
              const old = st.txs.find(t => t.id === draft.editId);
              if (!old) throw Error('Операция уже удалена');
              Object.assign(old,tx);
            } else st.txs.push({id:crypto.randomUUID(),createdAt:Date.now(),...tx});
          });
        }
      } catch (e) { a.toast(e.message || 'Не удалось сохранить операцию'); return; }
      a.setMonth(tx.date.slice(0, 7));
      const edited = !!draft.editId;
      draft = null; error = ''; tplOpen = false;
      a.go('feed');
      a.toast(edited ? 'Сохранено' : 'Добавлено');
    };
  },
};
