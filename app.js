import historyLog from './screens/historyLog.js';
import imports from './screens/imports.js';
import insights from './screens/insights.js';
import pair from './screens/pair.js';
import forecast from './screens/forecast.js';
import accounts from './screens/accounts.js';
import manage from './screens/manage.js';
import { trashTx } from './lib/manage.js';
import { removalError } from './lib/savings.js';
// Роутер и оболочка приложения. Каждый экран — модуль в screens/: { render(s, a) → html, bind(root, s, a) }.
import { PEOPLE, WALLETS, applyProfiles } from './ledger.js';
import { store } from './store.js';
import { $, $$, esc, ic, av, nameOf, dayLabel, todayStr, shiftMonth, money as fm } from './core.js';
import home from './screens/home.js';
import feed, { txView } from './screens/feed.js';
import stats from './screens/stats.js';
import add, { startEdit, startWith, reset as resetDraft, isEditing } from './screens/add.js';
import more, { plans } from './screens/more.js';
import settings from './screens/settings.js';
import budgets from './screens/budgets.js';
import goals from './screens/goals.js';
import recurring from './screens/recurring.js';
import data from './screens/data.js';
import profile from './screens/profile.js';
import syncScreen from './screens/sync.js';
import dateScreen from './screens/date.js';
import challenges from './screens/challenges.js';
import wrapped from './screens/wrapped.js';
import templates from './screens/templates.js';
import calendar from './screens/calendar.js';
import scan from './screens/scan.js';
import savings from './screens/savings.js';
import inbox from './screens/inbox.js';
import { initInbox } from './lib/inbox-ui.js';
import notifications from './screens/notifications.js';
import * as push from './lib/push.js';
import * as sync from './lib/sync.js';
import onboarding from './screens/onboarding.js';
import { lockScreen, confirmPin, closePad } from './screens/lock.js';
import { applyTheme, applyAccents } from './lib/appearance.js';
import { shouldLock } from './lib/pin.js';
import './lib/profile-icons.js';
import { method as methodOf } from './ledger.js';
import { runRecurring } from './lib/recurring.js';
import { sheetBlock, bindSheetBlock } from './lib/together-ui.js';
import { initBadges } from './lib/badges.js';
import { parseQuickLink, findTemplate, isSecret } from './lib/tools.js';
import { quickAdd } from './lib/tools-ui.js';
import { openSheet } from './planui.js';

const SCREENS = { plans, historyLog, imports, insights, pair, forecast, accounts, manage, home, feed, stats, add, more, settings, budgets, goals, recurring, data, profile, sync: syncScreen, date: dateScreen, challenges, wrapped, templates, calendar, inbox, notifications, savings, scan };
const TAB_OF = {
  historyLog: 'feed', imports: 'feed', templates: 'feed',
  savings: 'accounts', manage: 'accounts',
  insights: 'plans', stats: 'plans', pair: 'plans', forecast: 'plans', budgets: 'plans',
  goals: 'plans', recurring: 'plans', date: 'plans', challenges: 'plans', wrapped: 'plans', calendar: 'plans',
  scan: 'add',
};
const view = $('#view'), nav = $('#tabs'), sheet = $('#sheet'), toastEl = $('#toast');

let route = 'home';
// Переход из push-уведомления (?go=<экран>): открываем нужный экран после запуска.
try {
  const go = new URLSearchParams(location.search).get('go');
  if (go && SCREENS[go]) { route = go; window.history.replaceState(null, '', location.pathname + location.hash); }
} catch {}
let shownRoute = null, enterTimer = null;
let month = todayStr().slice(0, 7);
let history = [];

// ---------- Профили, тема, блокировка ----------
const needLock = (s) => !!(s.viewer && s.settings.pins?.[s.viewer]);
let locked = needLock(store.get());   // при запуске PIN спрашивается всегда
let locking = false, hiddenAt = 0;
/** Имена, цвета и тема из сохранённых данных → ledger.js и CSS. Вызывается при старте и после каждого изменения. */
const applyAll = (s) => {
  const root = document.documentElement;
  root.dataset.density = s.settings.compact ? 'compact' : 'regular';
  root.style.setProperty('--reading-size', [16,18,20].includes(s.settings.readingSize) ? s.settings.readingSize+'px' : '16px');
  applyProfiles(s.profiles); applyAccents(s.profiles); applyTheme(s.settings.theme); };
applyAll(store.get());

async function runLock() {
  if (locking) return;
  locking = true;
  const r = await lockScreen(store.get(), api);
  locking = false;
  if (r === 'cancelled') return render();
  locked = false;
  if (r === 'switched') { resetDraft(); route = 'home'; history = []; }
  render();
}
function lockNow() {
  if (!needLock(store.get())) return;
  closePad(); sheet.hidden = true; sheet.innerHTML = '';
  locked = true; render();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  const s = store.get();
  if (!locked && needLock(s) && shouldLock({ hiddenAt, now: Date.now(), autoLockMin: s.settings.autoLockMin })) lockNow();
  hiddenAt = 0;
});

/** Войти как другой человек; если у него есть PIN — сначала спрашиваем его. */
async function chooseUser(p, { cancelable = true } = {}) {
  const s = store.get();
  if (s.settings.pins?.[p] && (await confirmPin(p, { title: `PIN-код: ${nameOf(p)}`, sub: 'Чтобы войти под этим именем', cancelable })) !== true) return;
  locked = false; resetDraft(); route = 'home'; history = [];
  store.setViewer(p);
}

// ---------- API для экранов ----------
const api = {
  store,
  get route() { return route; },
  get month() { return month; },
  setMonth(m) { month = m; },
  today: todayStr,
  name: nameOf,
  render: () => render(),
  go(r, opts = {}) {
    SCREENS[route]?.leave?.();
    if (r === 'add' && !opts.keepDraft && !isEditing()) resetDraft();
    if (!opts.back) history.push(route);
    route = r; render(); window.scrollTo(0, 0);
  },
  back() { SCREENS[route]?.leave?.(); route = history.pop() || TAB_OF[route] || 'home'; render(); window.scrollTo(0, 0); },
  editTx(t) { startEdit(t, store.get()); route = 'add'; render(); window.scrollTo(0, 0); },
  openTx: openTransactionSheet,
  toast,
  lock: lockNow,
};
window.__app = api; // для тестов и отладки

let toastTimer;
function toast(msg, action) {
  toastEl.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
  toastEl.hidden = false;
  if (action) $('button', toastEl).onclick = () => { toastEl.hidden = true; action.fn(); };
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (toastEl.hidden = true), action ? 5000 : 2200);
}

// ---------- Шторка операции ----------
function openTransactionSheet(id, confirmDelete = false) {
  const s = store.get(), t = s.txs.find((x) => x.id === id); if (!t) return;
  const v = txView(t, s.viewer), mine = !isSecret(t, s.viewer, todayStr());
  const own = ['adjustment','debtAdjustment'].includes(t.type) ? 'Управление балансом' : t.goalId ? 'Цели' : t.type === 'saving' ? 'Накопления' : '';   // правятся в своём разделе
  const kv = (k, val) => `<div class="row"><span class="muted">${k}</span><b>${val}</b></div>`;
  const mname = (m) => (m === 'cash' ? 'Наличные' : 'Карта');
  let rows = kv('Дата', `${dayLabel(t.date)}, ${t.date.slice(8)}.${t.date.slice(5, 7)}.${t.date.slice(0, 4)}`);
  if (t.type === 'expense') rows += kv('Кто', esc(nameOf(t.person))) + kv('Тип', t.scope === 'personal' ? 'Личная' : `Общая, ${t.shareMax}/${100 - t.shareMax}`) + kv('Откуда', esc(WALLETS[t.paidFrom])) + kv('Способ', mname(methodOf(t)));
  if (t.type === 'income') rows += kv('Кто', esc(nameOf(t.person))) + kv('Куда', esc(WALLETS[t.wallet])) + kv('Способ', mname(methodOf(t)));
  if (t.type === 'saving') rows += kv('Кто', esc(nameOf(t.person))) + kv(t.amount > 0 ? 'Откуда' : 'Куда', esc(WALLETS[t.wallet])) + kv('Способ', mname(methodOf(t)));
  if (t.type === 'transfer') rows += kv('Откуда', esc(WALLETS[t.from])) + kv('Куда', esc(WALLETS[t.to]));
  if (t.type === 'adjustment') rows += kv('Кошелёк', esc(WALLETS[t.wallet])) + kv('Способ', mname(methodOf(t)));
  for (const [key,label] of [['accountId','Счёт'],['fromAccountId','Со счёта'],['toAccountId','На счёт']]) {
    const acc = mine && t[key] && s.accounts.find(x => x.id === t[key]);
    if (acc) rows += kv(label, esc(acc.name));
  }
  if (t.note && mine) rows += kv('Заметка', esc(t.note));
  const photo = mine && /^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(t.photo)
    ? `<details><summary>Фото чека</summary><img src="${t.photo}" alt="Чек" style="max-width:100%"></details>` : '';
  const duplicate = mine && !own && ['expense','income','transfer'].includes(t.type);
  const actionHtml = confirming => `${duplicate && !confirming ? '<button class="ghost" data-sheet="copy">Повторить сегодня</button>' : ''}
    <div class="btns">${confirming ? `<button data-sheet="cancel">Не удалять</button><button class="del" data-sheet="del2">Да, удалить</button>` : `<button data-sheet="edit" ${mine && !own ? '' : 'disabled style="opacity:.4"'} ${own ? `title="Меняется в разделе «${own}»"` : ''}>Изменить</button><button class="del" data-sheet="del">Удалить</button>`}</div>`;
  const { el, close } = openSheet(`<div class="row" style="justify-content:flex-start;gap:12px">${v.icon}<div><b style="font-size:18px">${esc(v.title)}</b></div></div>
    <div class="big ${v.cls}" style="margin-top:12px">${v.amt}</div><div class="kvs">${rows}</div>${photo}
    ${own ? `<p class="muted sm" style="margin:-4px 0 10px">Эта операция меняется в разделе «${own}». Здесь её можно только удалить.</p>` : ''}
    <div data-tx-actions>${actionHtml(confirmDelete)}</div>${sheetBlock(s, t)}`, {
      label: 'Операция',
      onClose: () => {
        const row = $$('button[data-id], button[data-tx]', view).find(b => b.dataset.id === id || b.dataset.tx === id);
        if (row && row !== document.activeElement) row.focus({ preventScroll: true });
      },
    });
  const actions = $('[data-tx-actions]', el);
  function showActions(confirming) {
    actions.innerHTML = actionHtml(confirming);
    $(confirming ? '[data-sheet="cancel"]' : '[data-sheet="del"]', actions).focus({ preventScroll: true });
  }
  bindSheetBlock(el, t);
  actions.onclick = e => {
    const act = e.target.closest('button[data-sheet]')?.dataset.sheet;
    if (act === 'copy') {
      close();
      const fields = ['type','person','category','scope','paidFrom','wallet','method','from','to','fromMethod','toMethod','note','hidden','shareMax','accountId','fromAccountId','toAccountId'];
      const copy = Object.fromEntries(fields.filter(k => t[k] != null).map(k => [k,t[k]]));
      startWith({ ...copy, amount: String(t.amount / 100).replace('.', ','), date: todayStr() }, store.get());
      api.go('add', { keepDraft:true });
    } else if (act === 'edit') { close(); api.editTx(t); }
    else if (act === 'del') showActions(true);
    else if (act === 'cancel') showActions(false);
    else if (act === 'del2') {
      close();
      const reason = removalError(store.get(), id);
      if (reason) return toast(reason);
      try {
        store.atomic(st => {
          const current = st.txs.find(x => x.id === id);
          if (JSON.stringify(current) !== JSON.stringify(t)) throw Error('Операция изменилась. Откройте её заново.');
          trashTx(st,current);
          st.txs = st.txs.filter(x => x.id !== id);
        });
        toast('В корзине на 30 дней', { label:'Отменить', fn: () => {
          try { store.restore(t); } catch (e) { toast(e.message); }
        } });
      } catch (e) { toast(e.message); }
    }
  };
}

// ---------- Знакомство и выбор пользователя ----------
function renderWho() {
  nav.innerHTML = '';
  const s = store.get();
  view.innerHTML = `<div class="stack" style="padding-top:12vh;text-align:center">
    <div class="empty" style="padding-bottom:0"><div class="big">${ic('users')}</div><h1>Мы</h1><p class="muted">Деньги вдвоём: у каждого своё, и общее тоже.<br>Кто сейчас с телефоном?</p></div>
    <button class="primary" data-who="max">Я — ${esc(s.profiles.max.name)}</button>
    <button class="ghost" data-who="dinara" style="text-align:center;font-weight:700">Я — ${esc(s.profiles.dinara.name)}</button></div>`;
  $$('[data-who]', view).forEach((b) => (b.onclick = () => chooseUser(b.dataset.who)));
}

// ---------- Рендер ----------
function renderNav() {
  const tab = TAB_OF[route] || route;
  if (!$('.dock', nav)) {   // меню строится один раз, дальше только переезжает индикатор
    const b = (t, i, l) => `<button data-tab="${t}" aria-label="${l}">${ic(i)}<span>${l}</span></button>`;
    nav.innerHTML = `<div class="dock"><div class="nav-brand" aria-hidden="true">Мы</div>
      ${b('home', 'home', 'Главная')}${b('feed', 'list', 'Операции')}
      <button class="plus" data-tab="add" aria-label="Добавить операцию">${ic('plus')}<span>Добавить</span></button>
      ${b('accounts', 'card', 'Счета')}${b('plans', 'calendar', 'Планы')}
      <button class="nav-settings" data-tab="more" aria-label="Настройки приложения">${ic('more')}<span>Настройки</span></button></div>`;
    $$('[data-tab]', nav).forEach((el) => (el.onclick = () => {
      if (el.dataset.tab !== 'add' && el.dataset.tab !== 'more') history = [];
      if (el.dataset.tab !== route) api.go(el.dataset.tab);
    }));
  }
  $$('[data-tab]', nav).forEach((el) => {
    const on = el.dataset.tab === tab;
    el.classList.toggle('on', on);
    if (on) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
  });
}

function render() {
  const s = store.get();
  const fk = document.activeElement?.dataset?.fk;   // чтобы фокус не терялся при перерисовке
  delete view.dataset.route;
  nav.hidden = route === 'add' || !s.settings.onboarded || !s.viewer || locked;
  if (!s.settings.onboarded && route === 'sync' && sync.peekPendingInvite() && !locked) {
    view.innerHTML = syncScreen.render(s, api);
    syncScreen.bind(view, s, api);
    $('[data-back]', view).onclick = () => { sync.takePendingInvite(); route = 'home'; render(); };
    return;
  }
  if (!s.settings.onboarded) {
    nav.innerHTML = ''; view.innerHTML = onboarding.render(s, api); onboarding.bind(view, s, api);
    return restoreFocus(fk);
  }
  if (locked && !needLock(s)) locked = false;
  if (locked) { nav.innerHTML = ''; view.innerHTML = ''; runLock(); return; }
  if (!s.viewer) return renderWho();
  const screen = SCREENS[route] || SCREENS.home;
  renderNav();
  view.dataset.route = route;
  view.innerHTML = screen.render(s, api);
  if (['home','feed','accounts','plans'].includes(route)) {
    const settingsButton = `<button class="section-settings" type="button" aria-label="Настройки приложения" data-settings-hub>${ic('more')}</button>`;
    (route === 'home' ? $('.topr', view) : $('.top', view))?.insertAdjacentHTML('beforeend', settingsButton);
    $('[data-settings-hub]', view)?.addEventListener('click', () => api.go('more'));
  }
  if (!view.querySelector('h1')) view.insertAdjacentHTML('afterbegin', `<h1 class="sr-only">${({ home: 'Главная', feed: 'Лента операций', stats: 'Итоги' })[route] || 'Мы'}</h1>`);
  if (shownRoute !== route) {   // анимация появления — только при переходе на другой экран, не при перерисовке
    const title = view.querySelector('h1');
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
    view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter');
    view.dataset.fresh = '1';   // экран однократно читает этот флаг, чтобы запустить счётчики и график
    clearTimeout(enterTimer); enterTimer = setTimeout(() => view.classList.remove('enter'), 900);
  }
  shownRoute = route;
  $$('[data-m]', view).forEach((b) => (b.onclick = () => { month = shiftMonth(month, +b.dataset.m); render(); }));
  $$('[data-back]', view).forEach((b) => (b.onclick = () => api.back()));
  $$('[data-switch]', view).forEach((b) => (b.onclick = () => chooseUser(s.viewer === 'max' ? 'dinara' : 'max')));
  screen.bind(view, s, api);
  restoreFocus(fk);
  openQuickLink(s);
}
function restoreFocus(fk) {
  if (!fk) return;
  const el = [...document.querySelectorAll('[data-fk]')].find((e) => e.dataset.fk === fk);
  if (el && !el.disabled) el.focus({ preventScroll: true });
}

// Быстрая ссылка (?add=…&cat=… или ?tpl=…): разбираем при старте, выполняем, когда приложение разблокировано.
let pendingLink = parseQuickLink(location.search);
if (pendingLink) { try { window.history.replaceState(null, '', location.pathname + location.hash); } catch {} }
function openQuickLink(s) {
  if (!pendingLink || locked || !s.viewer || !s.settings.onboarded) return;
  const l = pendingLink; pendingLink = null;
  setTimeout(() => {
    if (l.tpl) {
      const it = findTemplate(s.templates, l.tpl);
      if (it) quickAdd(it, api); else toast(`Шаблон «${l.tpl}» не найден`);
    } else { startWith(l, store.get()); api.go('add', { keepDraft: true }); }
  }, 0);
}

// Запись на телефон не удалась: постоянная плашка сверху, пока запись снова не пройдёт.
function saveWarn() {
  let el = $('#savewarn');
  if (!store.saveFailed()) { if (el) el.remove(); return; }
  if (el) return;
  el = document.createElement('div');
  el.id = 'savewarn'; el.setAttribute('role', 'alert');
  el.innerHTML = `<span><b>Изменения не сохраняются.</b> В памяти телефона нет места или запись запрещена. Сохраните копию, чтобы ничего не потерять.</span><button>Копия</button>`;
  $('button', el).onclick = () => api.go('data');
  document.body.append(el);
}
store.subscribe(() => { applyAll(store.get()); render(); saveWarn(); });
try { navigator.storage?.persist?.().catch(() => {}); } catch {}   // просим браузер не вычищать данные при нехватке места
render();
// Регулярные платежи: проводим пропущенное при запуске и при возвращении в приложение.
const runRec = () => { const n = runRecurring(store, todayStr()); if (n) toast(`Добавлено регулярных платежей: ${n}`); };
runRec();
initBadges(store, toast, todayStr);   // новые достижения и пройденные челленджи: тост + конфетти
initInbox(store, api, todayStr);   // «Что нового»: напоминания, значок на иконке, тост про новое
sync.init();
push.init();
push.onNotificationGo((r) => { if (SCREENS[r] && !locked && store.get().viewer) api.go(r); });
sync.subscribe(() => { if (route === 'sync' && sync.isConnected()) render(); });
if (sync.peekPendingInvite()) { route = 'sync'; render(); }
document.addEventListener('visibilitychange', () => { if (!document.hidden) runRec(); });
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // Приложение открывается из сохранённой копии; когда в фоне скачалась новая версия, предлагаем перезапуск.
  let told = false;
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type !== 'updated' || told) return;
    told = true;
    // с задержкой: стартовые сообщения (регулярные платежи, «Что нового») не должны его затереть, а остальные файлы — успеть докачаться
    setTimeout(() => toast('Доступна новая версия', { label: 'Обновить', fn: () => location.reload() }), 3000);
  });
}
