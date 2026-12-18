import { parseMoney, formatMoney } from '../ledger.js';
import { normalizePhone, phoneCooldownMs } from '../lib/auth.js';
import { createWalletScreen, entryRequest, fetchWallets, walletBalance, walletField } from './secureWallets.js';
import { createBudgetScreen } from './secureBudgets.js';
import { categorizedEntryRequest, categoryField, createCategoryScreen, fetchCategories } from './secureCategories.js';
import { historyEntries, mountHistory } from './secureHistory.js';

const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;');
const today = () => {
  const d = new Date();
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0,10);
};

const trashDate = new Intl.DateTimeFormat('ru-RU', {dateStyle:'short', timeStyle:'short'});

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
  let authMode = 'login', authMethod = 'email', pendingPhone = '', smsAllowedAt = 0, resendTimer;
  let phoneStatus = 'unknown', phoneCheck = 0;
  const rpc = (name, args = {}) => api.rpc('we_' + name, args);
  const walletScreen = createWalletScreen({
    root, rpc, today, userId:() => user?.id, canShare:() => Boolean(pair),
    render:(content, notice) => paint(`${areas('wallets')}${content}`, notice, true),
  });
  const categoryScreen = createCategoryScreen({root,rpc,render:paint,userId:() => user?.id,canShare:() => Boolean(pair)});
  const budgetScreen = createBudgetScreen({root,rpc,render:paint,today,userId:() => user?.id,canShare:() => Boolean(pair)});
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
  function paint(content, notice = '', inWallets = false) {
    root.innerHTML = `<div class="secure"><header><h1>${user ? 'Мы' : 'Отдельные аккаунты'}</h1>${user ? `<div class="sa-head-actions">
      <button data-act="wallets" ${inWallets ? 'aria-current="page"' : ''}>Счета</button><button data-act="logout">Выйти</button></div>` : ''}</header>
      ${user ? `<p>${user.email ? esc(user.email) : 'Вход по телефону'}</p>` : ''}
      <p role="status" tabindex="-1">${esc(notice)}</p><p role="alert" tabindex="-1"></p>${content}</div>`;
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
    await load();
  }
  function areas(selected = scope) {
    const buttons = [['personal', 'Личные'], ['shared', 'Общие'], ['trash', 'Корзина']];
    return `<div class="sa-tabs sa-areas" role="group" aria-label="Область учёта">${buttons.map(([act, label]) =>
      `<button data-act="${act}" aria-pressed="${act === selected}">${label}</button>`).join('')}</div>`;
  }
  function entryHead(t) {
    return `<div class="sa-row"><b>${esc(t.title)}</b><b>${t.kind === 'income' ? '+' : '−'}${formatMoney(t.amount)}</b></div>`;
  }
  function entryRow(t) {
    return `<article>${entryHead(t)}
      <small>${esc(t.date)} · ${t.owner === user.id ? 'Вы' : 'Партнёр'}</small>
      ${t.owner === user.id ? `<div class="sa-row"><button data-act="edit" data-id="${esc(t.id)}">Изменить</button><button data-act="to-trash" data-id="${esc(t.id)}" aria-label="В корзину: ${esc(t.title)}">В корзину</button></div>` : ''}</article>`;
  }
  function searchHistory() {
    if (!api.session() || scope === 'shared' && !pair) return;
    const rows = historyEntries(entries,scope,user.id,Boolean(pair));
    mountHistory({root,render:content => paint(areas() + content),entries:rows,scope,userId:user.id,
      wallets:() => fetchWallets(rpc,user.id),categories:() => fetchCategories(rpc,user.id),row:entryRow});
  }
  function dashboard(notice = '') {
    const shared = scope === 'shared';
    const list = entries.filter(t => t.scope === scope && (shared || t.owner === user.id));
    const net = entryNetMinor(list);
    const invite = !pair ? `<section><h2>Общий учёт</h2><p>Создайте пару или введите код партнёра. Личные операции останутся в вашем аккаунте.</p>
      <button data-act="create">Создать пару</button><form data-form="join"><label>Код приглашения<input name="code" required autocomplete="off"></label><button>Присоединиться</button></form></section>`
      : pair.members === 1 ? '<section><h2>Пригласить партнёра</h2><button data-act="invite">Получить код</button><p id="sa-code" aria-live="polite"></p></section>' : '';
    paint(`${areas()}
      ${shared ? invite : ''}
      ${shared && !pair ? '' : `<section aria-labelledby="sa-net-label"><p id="sa-net-label">${shared ? 'Общие' : 'Личные'} операции: доходы минус расходы</p>
        <strong>${walletBalance(net?.toString())}</strong>
        <p>${net === null ? 'Не удалось рассчитать итог. Обновите журнал.' : 'Это итог операций, не остаток на счетах. Начальные остатки, сверки и переводы сюда не входят.'}</p>
        <button data-main data-act="new">Добавить операцию</button></section>
        <section><div class="sa-row"><h2>Операции</h2><div class="sa-head-actions">
          <button data-act="history">Поиск и фильтры</button><button data-act="categories">Категории</button><button data-act="budgets">Бюджеты</button><button data-act="refresh">Обновить</button></div></div>
        ${list.map(entryRow).join('') || '<p>Здесь появятся доходы и расходы.</p>'}</section>`}`, notice);
  }
  function trashDashboard(notice = '') {
    const items = trashed?.map(t => {
      const until = new Date(t.expires_at);
      const expiry = t.expires_at && Number.isFinite(+until)
        ? `<small>Можно восстановить до <time datetime="${esc(t.expires_at)}">${esc(trashDate.format(until))}</time></small>` : '';
      return `<article>${entryHead(t)}<small>${esc(t.date)} · ${t.scope === 'shared' ? 'Общая' : 'Личная'}</small>
        ${expiry}<button data-act="restore" data-id="${esc(t.id)}" aria-label="Восстановить: ${esc(t.title)}">Восстановить</button></article>`;
    }).join('');
    paint(`${areas('trash')}<section aria-labelledby="sa-trash-title">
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
  async function editor(t) {
    root.querySelector('[role=status]').textContent = 'Загружаем счета и категории…';
    const [walletResult,categoryResult] = await Promise.allSettled([fetchWallets(rpc,user.id),fetchCategories(rpc,user.id)]);
    if (!api.session()) throw Error('Сессия истекла. Войдите снова.');
    const wallets = walletResult.status === 'fulfilled' ? walletResult.value : null;
    const categories = categoryResult.status === 'fulfilled' ? categoryResult.value : null;
    const walletWarning = !wallets && walletResult.reason?.status !== 404 && !t?.wallet_id
      ? '<p>Счета сейчас недоступны. Можно сохранить операцию без счёта.</p>' : '';
    const categoryWarning = !categories && categoryResult.reason?.status !== 404 && !t?.category_id
      ? '<p>Категории сейчас недоступны. Можно сохранить операцию без категории.</p>' : '';
    paint(`<section><h2>${scope === 'shared' ? 'Общая операция' : 'Личная операция'}</h2><p>${scope === 'shared' ? 'Партнёр увидит сумму и название, а также счёт и категорию, если они выбраны.' : 'Видна только вам.'}</p>
      <form data-form="save" data-id="${esc(t?.id)}">
      <label>Тип<select name="kind"><option value="expense">Расход</option><option value="income" ${t?.kind === 'income' ? 'selected' : ''}>Доход</option></select></label>
      <label>Сумма, ₽<input inputmode="decimal" name="amount" required value="${t ? (t.amount/100).toFixed(2).replace('.',',') : ''}"></label>
      <label>Название<input name="title" maxlength="150" required value="${esc(t?.title)}"></label>
      <label>Дата<input type="date" name="date" required value="${esc(t?.date || today())}"></label>
      ${walletField(wallets, scope, t?.wallet_id)}${walletWarning}
      <div data-entry-category></div>${categoryWarning}
      <button data-main>Сохранить</button><button type="button" data-act="cancel">Отмена</button></form></section>`);
    const kind = root.querySelector('[name=kind]');
    const slot = root.querySelector('[data-entry-category]');
    const selected = new Map([[t?.kind ?? 'expense',t?.category_id ?? '']]);
    const paintCategory = () => { slot.innerHTML = categoryField(categories,scope,kind.value,t,selected.get(kind.value)); };
    kind.onchange = paintCategory;
    slot.onchange = e => { if (e.target.name === 'category_id') selected.set(kind.value,e.target.value); };
    paintCategory();
    root.querySelector('[name=amount]').focus();
  }
  async function load() {
    trashed = null;
    paint('<button data-act="refresh">Повторить загрузку</button>', 'Загружаем операции…');
    [pair, entries] = await Promise.all([rpc('pair_state'), rpc('entry_list')]);
    dashboard();
  }
  async function run(fn) {
    if (busy) return;
    busy = true;
    root.setAttribute('aria-busy','true');
    try { await fn(); }
    catch (e) {
      if (user && !api.session()) {
        user = pair = trashed = null; entries = []; scope = 'personal';
        walletScreen.reset();
        categoryScreen.reset();
        budgetScreen.reset();
        authMode = 'login';
        const saved = e.balanceRecorded ? 'Корректировка записана. ' : e.transferRecorded ? 'Перевод записан. '
          : e.budgetRecorded ? 'Месячный лимит сохранён. ' : '';
        return signedOut(saved + 'Сессия истекла. Войдите снова.');
      }
      root.querySelector('[role=status]').textContent = '';
      const alert = root.querySelector('[role=alert]');
      alert.textContent = e.message || 'Ошибка соединения. Повторите попытку.';
      alert.focus();
    } finally { busy = false; root.removeAttribute('aria-busy'); }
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
    if (!b || !user) return;
    run(async () => {
      const act = b.dataset.act;
      if (act === 'logout') {
        paint('', 'Завершаем сеанс…');
        const logout = api.logout();
        user = pair = trashed = null; entries = []; scope = 'personal';
        walletScreen.reset();
        categoryScreen.reset();
        budgetScreen.reset();
        authMode = 'login';
        signedOut('Вы вышли из аккаунта.');
        await logout;
        return;
      }
      if (act === 'personal' || act === 'shared') {
        scope = act;
        await load();
        root.querySelector(`[data-act=${act}]`)?.focus();
        return;
      }
      if (act === 'wallets' || act.startsWith('wallet-')) return walletScreen.action(act, b.dataset.id);
      if (act === 'categories') return categoryScreen.open(scope);
      if (act === 'category-back') { dashboard(); root.querySelector('[data-act=categories]')?.focus(); return; }
      if (act.startsWith('category-')) return categoryScreen.action(act,b.dataset.id);
      if (act === 'budgets') return budgetScreen.open(scope);
      if (act === 'budget-back') { dashboard(); root.querySelector('[data-act=budgets]')?.focus(); return; }
      if (act.startsWith('budget-')) return budgetScreen.action(act,b.dataset.id);
      if (act === 'history') return searchHistory();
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
      if (act === 'cancel') return dashboard();
      if (act === 'new') return editor();
      if (act === 'invite') {
        const code = await rpc('pair_invite');
        root.querySelector('#sa-code').textContent = `Код на 24 часа: ${code}. Передайте только партнёру.`;
        return;
      }
      if (act === 'create') await rpc('pair_create');
      if (act === 'edit' || act === 'to-trash') {
        const t = entries.find(t => t.id === b.dataset.id && t.owner === user.id);
        if (!t) return;
        if (act === 'edit') return editor(t);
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
      await load();
    });
  };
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
        case 'category-save': return categoryScreen.save(f,values);
        case 'budget-save': return budgetScreen.save(f,values);
        case 'save': {
          const amount = parseMoney(values.amount);
          if (!amount || !values.title.trim()) throw new Error('Укажите положительную сумму и название.');
          const params = {p_id:f.dataset.id || (f.dataset.newId ||= crypto.randomUUID()),p_kind:values.kind,
            p_scope:scope,p_title:values.title.trim(),p_amount:amount,p_date:values.date};
          const previous = entries.find(t => t.id === f.dataset.id);
          const request = categorizedEntryRequest(params,values,previous) ?? entryRequest(params,values.wallet_id,previous?.wallet_id);
          await rpc(...request);
          break;
        }
      }
      await load();
    });
  };
  paint('', 'Проверяем вход…');
  await run(async () => {
    user = api.settings() && (await api.session())?.user;
    if (user) await load(); else signedOut();
  });
}
