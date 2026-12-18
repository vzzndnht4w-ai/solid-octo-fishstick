import { parseMoney, formatMoney } from '../ledger.js';
import { normalizePhone, phoneCooldownMs } from '../lib/auth.js';

const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;');
const today = () => {
  const d = new Date();
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0,10);
};

export async function renderSecure(root, api) {
  let user, pair, entries = [], scope = 'personal', busy = false;
  let authMode = 'login', authMethod = 'email', pendingPhone = '', smsAllowedAt = 0, resendTimer;
  let phoneStatus = 'unknown', phoneCheck = 0;
  const rpc = (name, args = {}) => api.rpc('we_' + name, args);
  function paint(content, notice = '') {
    root.innerHTML = `<div class="secure"><header><h1>${user ? 'Мы' : 'Отдельные аккаунты'}</h1>${user ? '<button data-act="logout">Выйти</button>' : ''}</header>
      ${user ? `<p>${user.email ? esc(user.email) : 'Вход по телефону'}</p>` : ''}
      <p role="status">${esc(notice)}</p><p role="alert" tabindex="-1"></p>${content}</div>`;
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
  function dashboard() {
    const shared = scope === 'shared';
    const list = entries.filter(t => t.scope === scope && (shared || t.owner === user.id));
    const total = list.reduce((sum,t) => sum + (t.kind === 'income' ? t.amount : -t.amount), 0);
    const invite = !pair ? `<section><h2>Общий учёт</h2><p>Создайте пару или введите код партнёра. Личные операции останутся в вашем аккаунте.</p>
      <button data-act="create">Создать пару</button><form data-form="join"><label>Код приглашения<input name="code" required autocomplete="off"></label><button>Присоединиться</button></form></section>`
      : pair.members === 1 ? '<section><h2>Пригласить партнёра</h2><button data-act="invite">Получить код</button><p id="sa-code" aria-live="polite"></p></section>' : '';
    paint(`<div class="sa-tabs" role="group" aria-label="Область учёта"><button data-act="personal" aria-pressed="${!shared}">Личные</button><button data-act="shared" aria-pressed="${shared}">Общие</button></div>
      ${shared ? invite : ''}
      ${shared && !pair ? '' : `<section><p>${shared ? 'Общий' : 'Личный'} баланс за всё время</p><strong>${formatMoney(total)}</strong>
        <button data-main data-act="new">Добавить операцию</button></section>
        <section><div class="sa-row"><h2>Операции</h2><button data-act="refresh">Обновить</button></div>
        ${list.map(t => `<article><div class="sa-row"><b>${esc(t.title)}</b><b>${t.kind === 'income' ? '+' : '−'}${formatMoney(t.amount)}</b></div>
          <small>${esc(t.date)} · ${t.owner === user.id ? 'Вы' : 'Партнёр'}</small>
          ${t.owner === user.id ? `<div class="sa-row"><button data-act="edit" data-id="${esc(t.id)}">Изменить</button><button data-act="delete" data-id="${esc(t.id)}">Удалить</button></div>` : ''}</article>`).join('') || '<p>Здесь появятся доходы и расходы.</p>'}</section>`}`);
  }
  function editor(t) {
    paint(`<section><h2>${scope === 'shared' ? 'Общая операция' : 'Личная операция'}</h2><p>${scope === 'shared' ? 'Партнёр увидит сумму и название.' : 'Видна только вам.'}</p>
      <form data-form="save" data-id="${esc(t?.id)}">
      <label>Тип<select name="kind"><option value="expense">Расход</option><option value="income" ${t?.kind === 'income' ? 'selected' : ''}>Доход</option></select></label>
      <label>Сумма, ₽<input inputmode="decimal" name="amount" required value="${t ? (t.amount/100).toFixed(2).replace('.',',') : ''}"></label>
      <label>Название<input name="title" maxlength="150" required value="${esc(t?.title)}"></label>
      <label>Дата<input type="date" name="date" required value="${esc(t?.date || today())}"></label>
      <button data-main>Сохранить</button><button type="button" data-act="cancel">Отмена</button></form></section>`);
    root.querySelector('[name=amount]').focus();
  }
  async function load() {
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
        user = pair = null; entries = []; scope = 'personal';
        authMode = 'login';
        return signedOut('Сессия истекла. Войдите снова.');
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
        user = pair = null; entries = []; scope = 'personal';
        authMode = 'login';
        signedOut('Вы вышли из аккаунта.');
        await logout;
        return;
      }
      if (act === 'personal' || act === 'shared') { scope = act; return load(); }
      if (act === 'cancel') return dashboard();
      if (act === 'new') return editor();
      if (act === 'invite') {
        const code = await rpc('pair_invite');
        root.querySelector('#sa-code').textContent = `Код на 24 часа: ${code}. Передайте только партнёру.`;
        return;
      }
      if (act === 'create') await rpc('pair_create');
      if (act === 'edit' || act === 'delete') {
        const t = entries.find(t => t.id === b.dataset.id && t.owner === user.id);
        if (!t) return;
        if (act === 'edit') return editor(t);
        if (!confirm(`Удалить «${t.title}» на ${formatMoney(t.amount)}?`)) return;
        await rpc('entry_delete', {p_id:t.id});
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
        case 'save': {
          const amount = parseMoney(values.amount);
          if (!amount || !values.title.trim()) throw new Error('Укажите положительную сумму и название.');
          await rpc('entry_save',{p_id:f.dataset.id || (f.dataset.newId ||= crypto.randomUUID()),p_kind:values.kind,p_scope:scope,p_title:values.title.trim(),p_amount:amount,p_date:values.date});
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
