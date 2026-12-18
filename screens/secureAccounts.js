import { parseMoney, formatMoney } from '../ledger.js';
import { normalizePhone, phoneCooldownMs } from '../lib/auth.js';
import { createWalletScreen, entryRequest, fetchWallets, walletBalance, walletField } from './secureWallets.js';
import { createBudgetScreen } from './secureBudgets.js';
import { createForecastScreen } from './secureForecast.js';
import { createReportsScreen } from './secureReports.js';
import { createAnalysisScreen, createMonthlyCardsScreen } from './secureReportViews.js';
import { categorizedEntryRequest, categoryField, createCategoryScreen, fetchCategories } from './secureCategories.js';
import { historyEntries, mountHistory } from './secureHistory.js';
import { featureLabels, normalizeFeatures, rpcFeature } from './secureFeatures.js';
import { ic } from '../icons.js';
import { createGoalScreen } from './secureGoals.js';
import { createFinancialDateScreen } from './secureFinancialDate.js';
import { createChallengeScreen } from './secureChallenges.js';
import { createScheduleScreen } from './secureSchedules.js';
import { createPurchasePlanScreen } from './securePurchasePlans.js';
import { secureDock, secureHeader, securePlanGroups, secureStatement, summarizeWallets } from './secureShell.js';

const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;');
const today = () => {
  const d = new Date();
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0,10);
};

const trashDate = new Intl.DateTimeFormat('ru-RU', {dateStyle:'short', timeStyle:'short'});
const JOURNAL_PAGE = 60;
const keepReading = () => true;
// These handlers only read or change the view. Server mutations never enter this set.
const ROUTE_READS = new Set(['home','operations','plans','refresh','personal','shared',
  'goals','goal-back','goal-refresh','goal-personal','goal-shared',
  'schedules','recurring','schedule-back','schedule-refresh','schedule-personal','schedule-shared',
  'wallets','wallet-refresh','new','new-income','edit','cancel']);
const ROUTE_TOP = new Set(['home','operations','plans','wallets','goals','goal-back',
  'schedules','recurring','schedule-back','forecast','stats','pair-plans','financial-date','challenges']);

// we_entry_list supplies active income/expense rows with individually safe integer amounts.
// Their combined value need not be a safe Number. An unreadable row must not become a zero.
export function entryNetMinor(rows) {
  let total = 0n;
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.amount) || row.amount <= 0 ||
        (row.kind !== 'income' && row.kind !== 'expense')) return null;
    const amount = BigInt(row.amount);
    total += row.kind === 'income' ? amount : -amount;
  }
  return total;
}

export async function renderSecure(root, api) {
  let user, pair, entries = [], trashed = null, scope = 'personal', busy = false;
  let page = 'home', balanceHidden = false, verifiedBalance = null, balanceRead = 0;
  let activeRun = null, journalReady = false;
  const nav = root.ownerDocument?.getElementById('tabs');
  const PLAN_SCREENS = new Set(['budgets','forecast','goals','schedules','recurring','pair-plans','financial-date','challenges','stats','insights','wrapped']);
  let scheduleRoute = 'schedules';
  const CLIENT_PLANS = new Set(['forecast','stats','insights','wrapped']);
  let authMode = 'login', authMethod = 'email', pendingPhone = '', smsAllowedAt = 0, resendTimer;
  let phoneStatus = 'unknown', phoneCheck = 0;
  let features = normalizeFeatures(), featureState = 'checking', featureCheck = 0;
  const canFeature = key => features[key] === true;
  function resetFeatures() {
    featureCheck++;
    features = normalizeFeatures();
    featureState = 'checking';
  }
  function featureNotice() {
    if (featureState === 'checking') return 'Проверяем доступность дополнительных разделов…';
    if (featureState === 'offline') return 'Не удалось проверить дополнительные разделы. Эта проверка не влияет на журнал и корзину.';
    const absent = Object.keys(featureLabels).filter(key => !canFeature(key)).map(key => featureLabels[key]);
    return absent.length ? 'Пока недоступны: ' + absent.join(', ') + '. Эта проверка не влияет на журнал и корзину.' : '';
  }
  function updateFeatureNav() {
    const status = root.querySelector('[data-secure-features]');
    if (!status) return;
    status.textContent = featureNotice();
    status.hidden = !status.textContent;
    const retry = root.querySelector('[data-act=feature-refresh]');
    if (retry) {
      retry.hidden = status.hidden;
      retry.disabled = featureState === 'checking';
    }
    const controls = [...root.querySelectorAll('button[data-feature]'),...(nav?.querySelectorAll('button[data-feature]') ?? [])];
    for (const button of controls) button.disabled = !canFeature(button.dataset.feature);
  }
  async function checkFeatures() {
    if (!user || !api.session()) return;
    const check = ++featureCheck;
    featureState = 'checking';
    updateFeatureNav();
    try {
      const result = await api.rpc('we_client_features', {});
      if (check !== featureCheck || !api.session()) return;
      features = normalizeFeatures(result);
      featureState = 'checked';
    } catch (error) {
      if (check !== featureCheck || !api.session()) return;
      features = normalizeFeatures();
      featureState = error?.status === 404 ? 'checked' : 'offline';
    }
    updateFeatureNav();
    if (page === 'home') void refreshHomeBalance();
  }
  function featureButton(key, label, active = '') {
    return `<button data-act="${key}" data-feature="${key}" ${canFeature(key) ? '' : 'disabled'} ${active}>${label}</button>`;
  }
  async function rpc(name, args = {}) {
    const feature = rpcFeature(name);
    if (feature && !canFeature(feature)) throw Error('Раздел пока недоступен. Проверьте подключение дополнительных разделов.');
    const check = featureCheck;
    try { return await api.rpc('we_' + name, args); }
    catch (error) {
      // RPC может существовать в базе, но ещё не быть доступен через PostgREST.
      // Не пробуем запасной путь записи после ошибки.
      if (feature && error?.code === 'PGRST202' && check === featureCheck && api.session()) {
        features = normalizeFeatures({...features,[feature]:false});
        updateFeatureNav();
      }
      throw error;
    }
  }
  const walletScreen = createWalletScreen({
    root, rpc, today, userId:() => user?.id, canShare:() => Boolean(pair), canFeature,
    render:(content, notice) => paint(`${areas('wallets')}${content}`, notice),
  });
  const categoryScreen = createCategoryScreen({root,rpc,render:paint,userId:() => user?.id,canShare:() => Boolean(pair)});
  const budgetScreen = createBudgetScreen({root,rpc,render:paint,today,userId:() => user?.id,canShare:() => Boolean(pair),
    backLabel:() => page === 'plans' ? 'К планам' : 'К операциям'});
  const forecastScreen = createForecastScreen({root,rpc,today,userId:() => user?.id,canShare:() => Boolean(pair),
    render:(content,notice) => paint(areas() + content,notice),});
  const goalScreen = createGoalScreen({root,rpc,render:paint,userId:() => user?.id,canShare:() => Boolean(pair)});
  const scheduleScreen = createScheduleScreen({root,rpc,render:paint,today,userId:() => user?.id,canShare:() => Boolean(pair)});
  const purchasePlanScreen = createPurchasePlanScreen({root,rpc,render:paint});
  const challengeScreen = createChallengeScreen({root,rpc,render:paint});
  const dateScreen = createFinancialDateScreen({root,rpc,render:paint,today,available:() => canFeature('financial-date'),userId:() => user?.id});
  const reportsScreen = createReportsScreen({root,rpc,today,userId:() => user?.id,canShare:() => Boolean(pair),canFeature,
    render:(content,notice) => paint(areas(scope,'stats-') + content,notice),});
  const reportDeps = {root,rpc,today,userId:() => user?.id,canShare:() => Boolean(pair)};
  const analysisScreen = createAnalysisScreen({...reportDeps,
    render:(content,notice) => paint(areas(scope,'insights-') + content,notice),});
  const cardsScreen = createMonthlyCardsScreen({...reportDeps,
    render:(content,notice,fullscreen) => paint(fullscreen ? content : areas(scope,'wrapped-') + content,notice,fullscreen),});
  function returnToPlan(action) {
    page = 'plans';
    plans();
    const button = root.querySelector(`[data-act=${action}]`);
    (button && !button.disabled ? button : root.querySelector('#sa-title'))?.focus();
  }
  async function trashRpc(name, args) {
    try { return await rpc(name, args); }
    catch (error) {
      if (error.status === 404) throw Error('Корзина пока не подключена. Попросите администратора обновить SQL для отдельных аккаунтов.');
      throw error;
    }
  }
  async function changeTrash(name, id) {
    const result = await trashRpc(name, {p_id:id});
    if (result?.id !== id) throw Error('Сервер не подтвердил изменение. Обновите список операций.');
  }
  function paint(content, notice = '', hideDock = false) {
    const menuOpen = root.querySelector('.sa-account-menu')?.open;
    root.innerHTML = `<div class="secure${user ? ' sa-shell' : ''}${user && page === 'home' ? ' home stack' : ''}">${secureHeader(page,user,pair,menuOpen)}
      <p role="status" tabindex="-1">${esc(notice)}</p><p role="alert" tabindex="-1"></p>${content}</div>`;
    if (nav) {
      nav.hidden = !user || hideDock;
      nav.innerHTML = user && !hideDock ? secureDock(page,canFeature('wallets'),scope !== 'shared' || Boolean(pair)) : '';
      nav.setAttribute('data-secure-dock','');
    }
    if (user) updateFeatureNav();
  }
  async function refreshHomeBalance() {
    const panel = root.querySelector('[data-secure-statement]');
    if (!panel) return;
    verifiedBalance = null;
    const person = user?.id, viewScope = scope, read = ++balanceRead;
    function put(summary, fallback) {
      if (read !== balanceRead || !panel.isConnected || user?.id !== person || scope !== viewScope || page !== 'home' || !api.session()) return;
      if (summary && !canFeature('wallets')) return;
      verifiedBalance = summary;
      panel.innerHTML = secureStatement(summary,viewScope,balanceHidden,walletBalance,fallback);
    }
    if (!canFeature('wallets') || scope === 'shared' && !pair) {
      put(null,featureState === 'checking' ? 'Проверяем доступность счетов…' : 'Остатки на счетах пока недоступны.');
      return;
    }
    put(null,'Проверяем остатки на счетах…');
    try {
      const wallets = await fetchWallets(rpc,person);
      put(summarizeWallets(wallets,viewScope,person,Boolean(pair)),'В этом разделе пока нет подтверждённых остатков.');
    } catch { put(null,'Не удалось получить остатки на счетах. Операции доступны отдельно.'); }
  }
  function authForm(email, phone) {
    const register = authMode === 'register';
    const byPhone = authMethod === 'phone';
    const unavailable = {
      checking:'Проверяем, подключены ли SMS…',
      disabled:'Вход по телефону в этом проекте пока не подключён. Воспользуйтесь почтой.',
      unsafe:'Вход по телефону недоступен, пока администратор не включит подтверждение номера. Воспользуйтесь почтой.',
      unknown:'Не удалось проверить настройки SMS. Попробуйте ещё раз или войдите по почте.',
    };
    return `<section aria-labelledby="sa-auth-title"><h2 id="sa-auth-title">${pendingPhone ? 'Подтверждение номера' : register ? 'Создание аккаунта' : 'Вход в аккаунт'}</h2>
      <div class="sa-tabs" role="group" aria-label="Действие">
      <button type="button" data-auth-mode="login" aria-pressed="${!register}">Войти</button>
      <button type="button" data-auth-mode="register" aria-pressed="${register}">Создать аккаунт</button></div>
      <div class="sa-tabs" role="group" aria-label="Способ входа">
      <button type="button" data-auth-method="email" aria-pressed="${!byPhone}">По почте</button>
      <button type="button" data-auth-method="phone" aria-pressed="${byPhone}">По телефону</button></div>
      ${register && !pendingPhone ? '<p>Если аккаунт уже есть, войдите тем же способом, чтобы не создать второй.</p>' : ''}
      ${byPhone ? phoneStatus !== 'ready' ? `<p>${unavailable[phoneStatus]}</p>
      ${phoneStatus === 'unknown' ? '<button type="button" data-phone-check>Проверить ещё раз</button>' : ''}`
      : pendingPhone ? `<form data-form="phone-code">
        <p id="sa-code-hint">Введите код из SMS. Последние цифры номера: ${esc(pendingPhone.slice(-4))}.</p>
        <label>Код из SMS<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required aria-describedby="sa-code-hint"></label>
        <button data-main>Подтвердить код и войти</button>
        <button type="button" data-phone-resend>Запросить код ещё раз</button>
        <button type="button" data-phone-change>Изменить номер</button></form>`
      : `<form data-form="phone-request">
        <label>Номер телефона<input type="tel" name="phone" autocomplete="tel" maxlength="32" value="${esc(phone)}" required aria-describedby="sa-phone-hint"></label>
        <p id="sa-phone-hint">Начните с «+» и кода страны, например +1 202 555 0143.</p>
        <button data-main>Получить код по SMS</button></form>`
      : `<form data-form="email-auth">
        <label>Электронная почта<input type="email" name="email" autocomplete="username" value="${esc(email)}" required></label>
        <label>Пароль<input type="password" name="password" autocomplete="${register ? 'new-password' : 'current-password'}" required></label>
        ${register ? '<p>После регистрации подтвердите адрес по ссылке из письма.</p>' : ''}
        <button data-main>${register ? 'Зарегистрироваться по почте' : 'Войти по почте'}</button></form>`}</section>`;
  }
  function updateResend() {
    clearTimeout(resendTimer);
    const button = root.querySelector('[data-phone-resend]');
    if (!button) return;
    const seconds = Math.ceil((smsAllowedAt - Date.now()) / 1000);
    button.disabled = seconds > 0;
    button.textContent = button.disabled ? `Повторить через ${seconds} с` : 'Запросить код ещё раз';
    if (button.disabled) resendTimer = setTimeout(updateResend, 1000);
  }
  function signedOut(message = '', email = '', phone = '') {
    const cfg = api.settings();
    paint(`<p>У каждого свой вход. Прежние операции остаются в старом журнале и сюда не переносятся.</p>${cfg ? authForm(email, phone) : ''}
      <section><details ${cfg ? '' : 'open'}><summary>Настройка Supabase</summary>
      <p>Это разовый шаг на каждом устройстве. Администратор настраивает базу один раз и передаёт обоим участникам один и тот же URL и публичный ключ. Не вводите секретный ключ. <a href="https://github.com/vzzndnht4w-ai/solid-octo-fishstick/blob/main/docs/ACCOUNTS-SETUP.md" target="_blank" rel="noopener">Инструкция по настройке базы</a>.</p>
      <form data-form="setup"><label>URL проекта<input type="url" required name="url" value="${esc(cfg?.url)}" placeholder="https://….supabase.co"></label>
      <label>Публичный ключ (publishable или anon)<input name="key" required value="${esc(cfg?.key)}"></label>
      <button data-main>Сохранить настройки</button></form></details></section>
      <a href="?legacy=1">Открыть прежнюю локальную версию</a>`, message);
    updateResend();
  }
  async function checkPhone() {
    const expected = ++phoneCheck;
    phoneStatus = 'checking';
    signedOut();
    root.querySelector('[data-auth-method=phone]')?.focus();
    const status = await api.phoneAuthStatus();
    if (expected !== phoneCheck || user || authMethod !== 'phone') return;
    phoneStatus = status;
    const card = root.querySelector('[aria-labelledby=sa-auth-title]');
    const active = root.ownerDocument.activeElement;
    const wasFocused = card?.contains(active);
    if (card) card.outerHTML = authForm();
    if (wasFocused) root.querySelector('[data-auth-method=phone]')?.focus();
  }
  async function sendPhoneCode(value) {
    if (phoneStatus !== 'ready') return;
    const phone = normalizePhone(value);
    const seconds = Math.ceil((smsAllowedAt - Date.now()) / 1000);
    if (seconds > 0) throw Error(`Запросить новый код можно через ${seconds} с.`);
    // Не повторяем запрос автоматически: даже при сетевой ошибке SMS могла уйти.
    smsAllowedAt = Date.now() + phoneCooldownMs;
    updateResend();
    root.querySelector('[role=status]').textContent = 'Запрашиваем код…';
    await api.requestPhoneCode(phone, authMode === 'register');
    pendingPhone = phone;
    signedOut('Запрос принят. Когда придёт SMS, введите код.');
    root.querySelector('[name=code]').focus();
  }
  async function openAccount() {
    user = api.session()?.user;
    if (!user) return signedOut('Войдите в аккаунт.');
    pendingPhone = '';
    clearTimeout(resendTimer);
    resetFeatures();
    void checkFeatures();
    // Authentication is complete; only the initial journal read can now be interrupted.
    const action = activeRun;
    if (action) action.read = true;
    root.removeAttribute('aria-busy');
    await load('',() => activeRun === action,'#sa-title');
  }
  function areas(selected = scope,prefix = '') {
    const buttons = [['personal', 'Личные'], ['shared', 'Общие']];
    return `<div class="sa-tabs sa-areas" role="group" aria-label="Область учёта">${buttons.map(([act, label]) =>
      `<button type="button" data-act="${prefix + act}" aria-pressed="${act === selected}" ${prefix && act === 'shared' && !pair ? 'disabled' : ''}>${label}</button>`).join('')}</div>`;
  }
  const entryAmount = t => (t.kind === 'income' ? '+' : '−') + formatMoney(t.amount);
  function entryHead(t) {
    return `<div class="sa-row"><b>${esc(t.title)}</b><b>${entryAmount(t)}</b></div>`;
  }
  function entryRow(t) {
    return `<article>${entryHead(t)}
      <small>${esc(t.date)} · ${t.owner === user.id ? 'Вы' : 'Партнёр'}</small>
      ${t.owner === user.id ? `<div class="sa-row"><button data-act="edit" data-id="${esc(t.id)}" aria-label="Изменить: ${esc(t.title)} · ${esc(t.date)} · ${entryAmount(t)}">Изменить</button><button data-act="to-trash" data-id="${esc(t.id)}" aria-label="В корзину: ${esc(t.title)}">В корзину</button></div>` : ''}</article>`;
  }
  // Keep the journal DOM bounded, even after many page turns. The source remains
  // the full, already-authorized in-memory snapshot for search and totals.
  const feedPositions = new WeakMap();
  function journalPosition(list) {
    let position = feedPositions.get(entries);
    if (!position || position.scope !== scope || position.owner !== user.id || position.start >= list.length) {
      position = {scope,owner:user.id,start:0};
      feedPositions.set(entries,position);
    }
    return position;
  }
  function bindJournalPager(list,position) {
    const feed = root.querySelector('.sa-feed');
    const output = feed.querySelector('[data-feed-rows]');
    const count = feed.querySelector('[data-feed-count]');
    const back = feed.querySelector('[data-feed-back]');
    const next = feed.querySelector('[data-feed-next]');
    for (const [button,offset] of [[back,-JOURNAL_PAGE],[next,JOURNAL_PAGE]]) {
      button.addEventListener('click',() => {
        if (button.disabled || !feed.isConnected || activeRun && !activeRun.read) return;
        const first = position.start += offset;
        const end = Math.min(first + JOURNAL_PAGE,list.length);
        output.innerHTML = list.slice(first,end).map(entryRow).join('');
        count.textContent = `Записи ${first + 1}–${end} из ${list.length}`;
        back.disabled = first === 0;
        next.disabled = end === list.length;
        count.focus({preventScroll:true});
      });
    }
  }
  function recentEntry(t) {
    const details = `<span class="tile" aria-hidden="true">${ic(t.kind === 'income' ? 'coins' : 'card')}</span>
      <span class="mid"><b>${esc(t.title)}</b><span class="sub">${t.owner === user.id ? 'Вы' : 'Партнёр'}</span></span>
      <span class="amt">${entryAmount(t)}<small>${esc(t.date)}</small></span>`;
    return `<article>${t.owner === user.id
      ? `<button class="tx" type="button" data-act="edit" data-id="${esc(t.id)}" aria-label="Изменить: ${esc(t.title)} · ${esc(t.date)} · ${entryAmount(t)}">${details}</button>`
      : `<div class="tx">${details}</div>`}</article>`;
  }
  function searchHistory() {
    if (!api.session() || scope === 'shared' && !pair) return;
    const rows = historyEntries(entries,scope,user.id,Boolean(pair));
    mountHistory({root,render:content => paint(areas() + content),entries:rows,scope,userId:user.id,
      wallets:() => fetchWallets(rpc,user.id),categories:() => fetchCategories(rpc,user.id),row:entryRow});
  }
  function plans(notice = '') {
    const enabled = feature => CLIENT_PLANS.has(feature) ? scope === 'personal' || Boolean(pair) : canFeature(feature);
    paint(securePlanGroups(PLAN_SCREENS,enabled,CLIENT_PLANS),notice);
  }
  function dashboard(notice = '') {
    if (page === 'plans') return plans(notice);
    const home = page === 'home', shared = scope === 'shared';
    const list = historyEntries(entries,scope,user.id,Boolean(pair));
    const net = entryNetMinor(list);
    const invite = !pair ? `<section><h2>Общий учёт</h2><p>Создайте пару или введите код партнёра. Личные операции останутся в вашем аккаунте.</p>
      <button data-act="create">Создать пару</button><form data-form="join"><label>Код приглашения<input name="code" required autocomplete="off"></label><button>Присоединиться</button></form></section>`
      : pair.members === 1 ? '<section><h2>Пригласить партнёра</h2><button data-act="invite">Получить код</button><p id="sa-code" aria-live="polite"></p></section>' : '';
    const allowed = !shared || Boolean(pair), recent = home ? [...list].sort((a,b) => String(b.date ?? '').localeCompare(String(a.date ?? ''))).slice(0,5) : list;
    const first = home && !list.length && allowed
      ? `<section class="first-money sa-first-money"><h2>С чего начнём?</h2><p>${shared ? 'Запишите первый общий доход или расход. Запись увидите вы и партнёр.' : 'Запишите первый личный доход или расход. Запись увидите только вы.'}</p><button class="primary" data-main data-act="new-income">Записать доход</button><p class="sa-unavailable-text">Разделить покупку · пока недоступно</p></section>` : '';
    const netPanel = `<section class="sa-net" aria-labelledby="sa-net-label"><p id="sa-net-label">${shared ? 'Общие' : 'Личные'} операции: доходы минус расходы</p>
        <strong>${walletBalance(net?.toString())}</strong>
        <p>${net === null ? 'Не удалось рассчитать итог. Обновите журнал.' : 'Это итог операций, не остаток на счетах. Начальные остатки, сверки и переводы сюда не входят.'}</p></section>`;
    const recentPanel = home && recent.length ? `<section class="sec sa-recent"><div class="row whead"><h2>Последние операции</h2>
      <button class="linkbtn" type="button" data-act="operations">Вся лента</button></div><div class="rlist">${recent.map(recentEntry).join('')}</div></section>` : '';
    const position = allowed && !home ? journalPosition(list) : null;
    const end = position && Math.min(position.start + JOURNAL_PAGE,list.length);
    const paged = position && list.length > JOURNAL_PAGE;
    const feed = allowed && !home ? `<section class="sa-feed"><div class="sa-row"><h2>Журнал</h2><div class="sa-head-actions">
        <button data-act="history">Поиск и фильтры</button>${featureButton('categories','Категории')}${featureButton('budgets','Бюджеты')}<button data-act="refresh">Обновить</button></div></div>
        ${paged ? `<p data-feed-count role="status" aria-atomic="true" tabindex="-1">Записи ${position.start + 1}–${end} из ${list.length}</p>
        <div class="sa-head-actions" role="group" aria-label="Страницы журнала">
          <button type="button" data-feed-back aria-label="Предыдущие операции" ${position.start === 0 ? 'disabled' : ''}>Предыдущие</button>
          <button type="button" data-feed-next aria-label="Следующие операции" ${end === list.length ? 'disabled' : ''}>Следующие</button></div>` : ''}
        ${list.length ? `<div data-feed-rows>${list.slice(position.start,end).map(entryRow).join('')}</div>` : '<p>Здесь появятся доходы и расходы.</p>'}</section>` : '';
    paint((allowed && home ? '<div data-secure-statement></div>' : '') + areas() + (shared ? invite : '') + first +
      (allowed && !home ? netPanel : '') + recentPanel + feed,notice);
    if (paged) bindJournalPager(list,position);
    if (home) void refreshHomeBalance();
  }
  function trashDashboard(notice = '') {
    const items = trashed?.map(t => {
      const until = new Date(t.expires_at);
      const expiry = t.expires_at && Number.isFinite(+until)
        ? `<small>Можно восстановить до <time datetime="${esc(t.expires_at)}">${esc(trashDate.format(until))}</time></small>` : '';
      return `<article>${entryHead(t)}<small>${esc(t.date)} · ${t.scope === 'shared' ? 'Общая' : 'Личная'}</small>
        ${expiry}<button data-act="restore" data-id="${esc(t.id)}" aria-label="Восстановить: ${esc(t.title)}">Восстановить</button></article>`;
    }).join('');
    paint(`${areas()}<section aria-labelledby="sa-trash-title">
      <div class="sa-row"><h2 id="sa-trash-title" tabindex="-1">Корзина</h2><button data-act="trash-refresh">Обновить</button></div>
      <p>Здесь только ваши операции. Их можно восстановить в течение 30 дней.</p>
      ${items ?? ''}${items === '' ? '<p>Корзина пуста.</p>' : ''}</section>`, notice);
  }
  async function loadTrash() {
    trashed = null;
    trashDashboard('Загружаем корзину…');
    const list = await trashRpc('entry_trash');
    if (!Array.isArray(list)) throw Error('Не удалось загрузить корзину. Попробуйте ещё раз.');
    trashed = list.filter(t => t?.owner === user.id);
    trashDashboard();
    root.querySelector('#sa-trash-title')?.focus();
  }
  async function editor(t, fromHistory = false, defaultKind = 'expense', current = keepReading) {
    const checkWallets = canFeature('wallets'), checkCategories = canFeature('categories');
    if (checkWallets || checkCategories) {
      paint(`<section><h2 id="sa-entry-loading" tabindex="-1">${scope === 'shared' ? 'Общая операция' : 'Личная операция'}</h2>
        <button type="button" data-act="cancel"${fromHistory ? ' data-return-history' : ''}${t ? ` data-id="${esc(t.id)}"` : ''}>Отмена</button></section>`,
        'Загружаем счета и категории…');
      root.querySelector('#sa-entry-loading')?.focus({preventScroll:true});
    }
    const [walletResult,categoryResult] = await Promise.allSettled([
      checkWallets ? fetchWallets(rpc,user.id) : null,
      checkCategories ? fetchCategories(rpc,user.id) : null,
    ]);
    if (!current()) return;
    if (!api.session()) throw Error('Сессия истекла. Войдите снова.');
    const wallets = canFeature('wallets') && walletResult.status === 'fulfilled' ? walletResult.value : null;
    const categories = canFeature('categories') && categoryResult.status === 'fulfilled' ? categoryResult.value : null;
    const walletWarning = checkWallets && !wallets && walletResult.reason?.status !== 404 && !t?.wallet_id
      ? '<p>Счета сейчас недоступны. Можно сохранить операцию без счёта.</p>' : '';
    const categoryWarning = checkCategories && !categories && categoryResult.reason?.status !== 404 && !t?.category_id
      ? '<p>Категории сейчас недоступны. Можно сохранить операцию без категории.</p>' : '';
    paint(`<section><h2>${scope === 'shared' ? 'Общая операция' : 'Личная операция'}</h2><p>${scope === 'shared' ? 'Партнёр увидит сумму и название, а также счёт и категорию, если они выбраны.' : 'Видна только вам.'}</p>
      <form data-form="save" data-id="${esc(t?.id)}"${fromHistory ? ' data-return-history' : ''}>
      <label>Тип<select name="kind"><option value="expense">Расход</option><option value="income" ${(t?.kind ?? defaultKind) === 'income' ? 'selected' : ''}>Доход</option></select></label>
      <label>Сумма, ₽<input inputmode="decimal" name="amount" required value="${t ? (t.amount/100).toFixed(2).replace('.',',') : ''}"></label>
      <label>Название<input name="title" maxlength="150" required value="${esc(t?.title)}"></label>
      <label>Дата<input type="date" name="date" required value="${esc(t?.date || today())}"></label>
      ${walletField(wallets, scope, t?.wallet_id)}${walletWarning}
      <div data-entry-category></div>${categoryWarning}
      <button data-main>Сохранить</button><button type="button" data-act="cancel">Отмена</button></form></section>`,'',true);
    const kind = root.querySelector('[name=kind]');
    const slot = root.querySelector('[data-entry-category]');
    const selected = new Map([[t?.kind ?? 'expense',t?.category_id ?? '']]);
    const paintCategory = () => { slot.innerHTML = categoryField(categories,scope,kind.value,t,selected.get(kind.value)); };
    kind.onchange = paintCategory;
    slot.onchange = e => { if (e.target.name === 'category_id') selected.set(kind.value,e.target.value); };
    paintCategory();
    root.querySelector('[name=amount]').focus();
  }
  async function load(notice = '', current = keepReading, focusAt = '') {
    trashed = null;
    journalReady = false;
    entries = [];
    paint(areas() + '<button type="button" data-act="refresh">Повторить загрузку</button>', 'Загружаем операции…');
    if (focusAt) root.querySelector(focusAt)?.focus({preventScroll:true});
    const [nextPair, rows] = await Promise.all([rpc('pair_state'), rpc('entry_list')]);
    if (!current()) return;
    if (!Array.isArray(rows)) throw Error('Не удалось прочитать журнал. Повторите загрузку.');
    [pair, entries] = [nextPair, rows];
    journalReady = true;
    dashboard(notice);
    if (focusAt) root.querySelector(focusAt)?.focus({preventScroll:true});
  }
  async function run(fn, {read = false, interrupt = read} = {}) {
    if (activeRun && !(interrupt && activeRun.read)) {
      if (interrupt) {
        const status = root.querySelector('[role=status]');
        if (status) status.textContent = 'Завершаем текущее действие. Попробуйте переключиться после подтверждения.';
      }
      return;
    }
    const action = {read};
    const current = () => activeRun === action;
    activeRun = action;
    busy = true;
    if (read) root.removeAttribute('aria-busy');
    else root.setAttribute('aria-busy','true');
    try { await fn(current); }
    catch (e) {
      if (!current()) return;
      if (user && !api.session()) {
        user = pair = trashed = null; entries = []; scope = 'personal'; page = 'home'; journalReady = false;
        verifiedBalance = null; balanceHidden = false;
        resetFeatures();
        walletScreen.reset();
        categoryScreen.reset();
        budgetScreen.reset();
        forecastScreen.reset();
        reportsScreen.reset();
        analysisScreen.reset();
        cardsScreen.reset();
        goalScreen.reset();
        scheduleScreen.reset();
        challengeScreen.reset();
        dateScreen.reset();
        purchasePlanScreen.reset();
        authMode = 'login';
        const saved = e.balanceRecorded ? 'Корректировка записана. ' : e.transferRecorded ? 'Перевод записан. '
          : e.budgetRecorded ? 'Месячный лимит сохранён. ' : e.financialDateRecorded ? 'Изменение встречи сохранено. '
          : e.goalRecorded || (e.purchasePlanRecorded ? e.purchasePlanRecorded + ' ' : '');
        return signedOut(saved + 'Сессия истекла. Войдите снова.');
      }
      root.querySelector('[role=status]').textContent = '';
      const alert = root.querySelector('[role=alert]');
      alert.textContent = e.message || 'Ошибка соединения. Повторите попытку.';
      alert.focus();
    } finally { if (current()) { activeRun = null; busy = false; root.removeAttribute('aria-busy'); } }
  }
  root.onclick = e => {
    const choice = e.target.closest('[data-auth-mode],[data-auth-method],[data-phone-change],[data-phone-resend],[data-phone-check]');
    if (!user && choice) {
      if (busy) return;
      if (choice.hasAttribute('data-phone-check')) { void checkPhone(); return; }
      if (choice.hasAttribute('data-phone-resend')) {
        if (pendingPhone) run(() => sendPhoneCode(pendingPhone));
        return;
      }
      const mode = choice.dataset.authMode;
      const method = choice.dataset.authMethod;
      const previousPhone = choice.hasAttribute('data-phone-change') ? pendingPhone : '';
      if (mode === authMode || method === authMethod) return;
      if (mode) authMode = mode;
      if (method) authMethod = method;
      pendingPhone = '';
      if (method === 'phone') { void checkPhone(); return; }
      if (method === 'email') phoneCheck++;
      signedOut('', '', previousPhone);
      root.querySelector(mode ? `[data-auth-mode=${mode}]` : method ? `[data-auth-method=${method}]` : '[name=phone]')?.focus();
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b || !user || b.disabled) return;
    const act = b.dataset.act;
    if (act === 'feature-refresh') { if (!activeRun || activeRun.read) void checkFeatures(); return; }
    const reportRoute = /^(insights|wrapped)(?:-(refresh|back|personal|shared))?$/.exec(act);
    const read = ROUTE_READS.has(act) || Boolean(reportRoute);
    run(async current => {
      const moveTop = ROUTE_TOP.has(act) || Boolean(reportRoute && (!reportRoute[2] || reportRoute[2] === 'back'));
      const menu = b.closest('.sa-account-menu') || (moveTop && root.querySelector('.sa-account-menu[open]'));
      if (menu) menu.open = false;
      if (moveTop) root.ownerDocument?.defaultView?.scrollTo(0,0);
      if (act === 'logout') {
        paint('', 'Завершаем сеанс…');
        const logout = api.logout();
        user = pair = trashed = null; entries = []; scope = 'personal'; page = 'home'; journalReady = false;
        verifiedBalance = null; balanceHidden = false;
        resetFeatures();
        walletScreen.reset();
        categoryScreen.reset();
        budgetScreen.reset();
        forecastScreen.reset();
        reportsScreen.reset();
        analysisScreen.reset();
        cardsScreen.reset();
        goalScreen.reset();
        scheduleScreen.reset();
        challengeScreen.reset();
        dateScreen.reset();
        purchasePlanScreen.reset();
        authMode = 'login';
        signedOut('Вы вышли из аккаунта.');
        await logout;
        return;
      }
      if (act === 'home' || act === 'operations' || act === 'plans') {
        page = act;
        if (!journalReady && page !== 'plans') return load('',current,'#sa-title');
        dashboard();
        root.querySelector('#sa-title')?.focus({preventScroll:true});
        return;
      }
      if (act === 'toggle-balance' && verifiedBalance && canFeature('wallets')) {
        balanceHidden = !balanceHidden;
        const panel = root.querySelector('[data-secure-statement]');
        if (panel) {
          panel.innerHTML = secureStatement(verifiedBalance,scope,balanceHidden,walletBalance,'');
          panel.querySelector('[data-act=toggle-balance]')?.focus();
        }
        return;
      }
      if (act === 'personal' || act === 'shared') {
        scope = act;
        if (page === 'wallets') page = 'home';
        return load('',current,`[data-act=${act}]`);
      }
      if (act === 'wallets' || act.startsWith('wallet-')) {
        page = 'wallets';
        return walletScreen.action(act,b.dataset.id,current);
      }
      if (act === 'categories') return categoryScreen.open(scope);
      if (act === 'category-back') { dashboard(); root.querySelector('[data-act=categories]')?.focus(); return; }
      if (act.startsWith('category-')) return categoryScreen.action(act,b.dataset.id);
      if (act === 'stats' || act === 'stats-refresh') return reportsScreen.open(scope,act === 'stats-refresh');
      if (act === 'stats-personal' || act === 'stats-shared') {
        const next = act === 'stats-personal' ? 'personal' : 'shared';
        if (next === scope || next === 'shared' && !pair) return;
        scope = next;
        await reportsScreen.open(scope);
        root.querySelector(`[data-act=${act}]`)?.focus();
        return;
      }
      if (act === 'stats-back') return returnToPlan('stats');
      if (reportRoute) {
        const [,mode,action] = reportRoute;
        if (action === 'back') return returnToPlan(mode);
        const panel = mode === 'insights' ? analysisScreen : cardsScreen;
        if (action === 'personal' || action === 'shared') {
          if (scope === action || action === 'shared' && !pair) return;
          scope = action;
        }
        page = 'plans';
        return panel.open(scope,Boolean(action),current);
      }
      if (act === 'forecast' || act === 'forecast-refresh') return forecastScreen.open(scope);
      if (act === 'forecast-back') { plans(); root.querySelector('[data-act=forecast]')?.focus(); return; }
      if (act === 'budgets') return budgetScreen.open(scope);
      if (act === 'budget-back') { dashboard(); root.querySelector('[data-act=budgets]')?.focus(); return; }
      if (act.startsWith('budget-')) return budgetScreen.action(act,b.dataset.id);
      if (act === 'goals' && canFeature('goals')) { page = 'plans'; return goalScreen.open(scope,current); }
      if (act === 'goal-back') return returnToPlan('goals');
      if (act === 'goal-cancel') return goalScreen.action(act,b.dataset.id,current);
      if (act === 'goal-refresh' && !canFeature('goals')) {
        await checkFeatures();
        if (!current()) return;
        if (!canFeature('goals')) return goalScreen.unavailable();
      }
      if (act.startsWith('goal-') && canFeature('goals')) return goalScreen.action(act,b.dataset.id,current);
      if ((act === 'schedules' || act === 'recurring') && canFeature('schedules')) {
        page = 'plans'; scheduleRoute = act;
        return scheduleScreen.open(scope,act === 'recurring' ? 'monthly' : 'calendar',current);
      }
      if (act === 'schedule-back') return returnToPlan(scheduleRoute);
      if (act === 'schedule-cancel') return scheduleScreen.action(act,b.dataset.id,current);
      if (act === 'schedule-refresh' && !canFeature('schedules')) {
        await checkFeatures();
        if (!current()) return;
        if (!canFeature('schedules')) return scheduleScreen.unavailable();
      }
      if (act.startsWith('schedule-') && canFeature('schedules')) return scheduleScreen.action(act,b.dataset.id,current);
      if (act === 'pair-plans') {
        if (!canFeature('purchase_plans')) return;
        page = 'plans';
        return purchasePlanScreen.open();
      }
      if (act === 'purchase-plan-back') return returnToPlan('pair-plans');
      if (act === 'purchase-plan-cancel') return purchasePlanScreen.action(act,b.dataset.id);
      if (act === 'purchase-plan-refresh' && !canFeature('purchase_plans')) await checkFeatures();
      if (act.startsWith('purchase-plan-')) {
        if (!canFeature('purchase_plans')) throw Error('Планы покупок пока недоступны. Проверьте подключение дополнительных разделов.');
        return purchasePlanScreen.action(act,b.dataset.id);
      }
      if (act === 'financial-date-back') return returnToPlan('financial-date');
      if (act === 'financial-date' && canFeature('financial-date')) { page = 'plans'; return dateScreen.open(); }
      if (act === 'financial-date-refresh' && !canFeature('financial-date')) {
        await checkFeatures();
        if (!canFeature('financial-date')) return dateScreen.unavailable();
      }
      if (act.startsWith('financial-date-') && canFeature('financial-date')) return dateScreen.action(act,b.dataset.id);
      if (act === 'challenges' && canFeature('challenges')) { page = 'plans'; return challengeScreen.open(); }
      if (act === 'challenge-back') return returnToPlan('challenges');
      if (act === 'challenge-cancel') return challengeScreen.action(act,b.dataset.id);
      if (act === 'challenge-refresh' && !canFeature('challenges')) {
        await checkFeatures();
        if (!canFeature('challenges')) return challengeScreen.unavailable();
      }
      if (act.startsWith('challenge-') && canFeature('challenges')) return challengeScreen.action(act,b.dataset.id);
      if (act === 'history') { page = 'operations'; return searchHistory(); }
      if (act === 'history-back') { dashboard(); root.querySelector('[data-act=history]')?.focus(); return; }
      if (act === 'trash' || act === 'trash-refresh') return loadTrash();
      if (act === 'restore') {
        const t = trashed?.find(t => t.id === b.dataset.id && t.owner === user.id);
        if (!t) return;
        await changeTrash('entry_restore', t.id);
        trashed = trashed.filter(x => x.id !== t.id);
        trashDashboard(t.scope === 'shared' ? 'Операция восстановлена в общем журнале.' : 'Операция восстановлена в личном журнале.');
        root.querySelector('[role=status]')?.focus();
        return;
      }
      if (act === 'cancel') {
        const form = b.closest('form[data-form=save]');
        const id = form?.dataset.id || b.dataset.id;
        const fromHistory = form?.hasAttribute('data-return-history') || b.hasAttribute('data-return-history');
        if (!journalReady && page !== 'plans') return load('',current,'#sa-title');
        dashboard();
        const target = fromHistory ? root.querySelector('[data-act=history]') : id
          ? [...root.querySelectorAll('[data-act=edit]')].find(button => button.dataset.id === id)
          : nav?.querySelector('[data-act=new]');
        (target ?? root.querySelector('#sa-title'))?.focus();
        return;
      }
      if (act === 'new' || act === 'new-income') {
        if (scope === 'shared' && !pair) return;
        if (page !== 'home' && page !== 'operations') page = 'operations';
        return editor(undefined,false,act === 'new-income' ? 'income' : 'expense',current);
      }
      if (act === 'invite') {
        const code = await rpc('pair_invite');
        root.querySelector('#sa-code').textContent = `Код на 24 часа: ${code}. Передайте только партнёру.`;
        return;
      }
      if (act === 'create') await rpc('pair_create');
      if (act === 'edit' || act === 'to-trash') {
        const t = entries.find(t => t.id === b.dataset.id && t.owner === user.id);
        if (!t) return;
        if (act === 'edit') return editor(t, Boolean(b.closest('[data-history-results]')),'expense',current);
        const shared = t.scope === 'shared' ? 'Партнёр тоже перестанет её видеть. ' : '';
        if (!confirm(`Переместить «${t.title}» на ${formatMoney(t.amount)} в корзину?

${shared}Операцию можно восстановить в течение 30 дней.`)) return;
        // На старой схеме прежний RPC удаляет навсегда. Не подменяем им перенос в корзину.
        await changeTrash('entry_to_trash', t.id);
        entries = entries.filter(x => x.id !== t.id);
        dashboard('Операция в корзине. Её можно восстановить в течение 30 дней.');
        root.querySelector('[role=status]')?.focus();
        return;
      }
      await load('',current,act === 'refresh' ? '#sa-title' : '');
    },{read,interrupt:read || act === 'logout'});
  };
  root.onkeydown = e => {
    if (e.key !== 'Escape') return;
    const menu = root.querySelector('.sa-account-menu[open]');
    if (!menu?.contains(e.target)) return;
    e.preventDefault();
    menu.open = false;
    menu.querySelector('summary')?.focus();
  };
  if (nav) nav.onclick = root.onclick;
  root.onsubmit = e => {
    e.preventDefault();
    const f = e.target, values = Object.fromEntries(new FormData(f));
    run(async () => {
      switch (f.dataset.form) {
        case 'setup':
          api.configure(values.url.trim(), values.key.trim());
          pendingPhone = ''; smsAllowedAt = 0; phoneCheck++;
          authMethod = 'email';
          return signedOut('Настройки сохранены. Подключение проверится при входе.');
        case 'email-auth': {
          const email = values.email.trim();
          if (authMode === 'register') {
            await api.register(email, values.password);
            authMode = 'login';
            signedOut('Подтвердите адрес по ссылке из письма и войдите.', email);
            return root.querySelector('[name=email]').focus();
          }
          await api.login(email, values.password);
          return openAccount();
        }
        case 'phone-request': return sendPhoneCode(values.phone);
        case 'phone-code':
          if (!pendingPhone) return signedOut('Сначала запросите код по SMS.');
          await api.verifyPhoneCode(pendingPhone, values.code);
          return openAccount();
        case 'join': await rpc('pair_join', {p_code:values.code.trim()}); break;
        case 'wallet-save': return walletScreen.save(f, values);
        case 'wallet-transfer-save': return walletScreen.transfer(f, values);
        case 'wallet-balance-review': return walletScreen.reviewBalance(values);
        case 'wallet-balance-confirm': return walletScreen.commitBalance();
        case 'goal-save':
          if (!canFeature('goals')) throw Error('Цели пока недоступны. Проверьте подключение дополнительных разделов.');
          return goalScreen.save(f,values);
        case 'schedule-save':
          if (!canFeature('schedules')) throw Error('Календарь пока недоступен. Проверьте подключение дополнительных разделов.');
          return scheduleScreen.save(f,values);
        case 'purchase-plan-save':
          if (!canFeature('purchase_plans')) throw Error('Планы покупок пока недоступны. Проверьте подключение дополнительных разделов.');
          return purchasePlanScreen.save(f,values);
        case 'financial-date-save':
        case 'financial-date-note':
          if (!canFeature('financial-date')) throw Error('Финансовое свидание пока недоступно. Проверьте подключение дополнительных разделов.');
          return dateScreen.save(f,values);
        case 'challenge-create':
          if (!canFeature('challenges')) throw Error('Челленджи пока недоступны. Проверьте подключение дополнительных разделов.');
          return challengeScreen.save(f,values);
        case 'category-save': return categoryScreen.save(f,values);
        case 'budget-save': return budgetScreen.save(f,values);
        case 'save': {
          const amount = parseMoney(values.amount);
          if (!amount || !values.title.trim()) throw new Error('Укажите положительную сумму и название.');
          const params = {p_id:f.dataset.id || (f.dataset.newId ||= crypto.randomUUID()),p_kind:values.kind,
            p_scope:scope,p_title:values.title.trim(),p_amount:amount,p_date:values.date};
          const previous = entries.find(t => t.id === f.dataset.id);
          // Отсутствующее поле ничего не отвязывает. Совместимый RPC на сервере
          // сохраняет прежние ссылки; форма, предлагающая смену ссылки, требует нового RPC.
          if (previous?.category_id && values.category_id === undefined && previous.kind !== params.p_kind)
            throw Error('Чтобы сменить тип этой операции, сначала загрузите список категорий.');
          const request = (values.category_id === undefined ? null : categorizedEntryRequest(params,values,previous)) ??
            (values.wallet_id === undefined ? ['entry_save', params] : entryRequest(params,values.wallet_id,previous?.wallet_id));
          await rpc(...request);
          await load('Операция сохранена.');
          root.querySelector('[role=status]')?.focus();
          return;
        }
      }
      await load();
    });
  };
  paint('', 'Проверяем вход…');
  await run(async () => {
    if (api.settings() && api.session()) await openAccount(); else signedOut();
  });
}
