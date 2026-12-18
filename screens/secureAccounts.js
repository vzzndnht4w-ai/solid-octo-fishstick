import { parseMoney, formatMoney } from '../ledger.js';

const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;');
const today = () => {
  const d = new Date();
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0,10);
};

export async function renderSecure(root, api) {
  let user, pair, entries = [], scope = 'personal', busy = false;
  const rpc = (name, args = {}) => api.rpc('we_' + name, args);
  function paint(content, notice = '') {
    root.innerHTML = `<div class="secure"><header><h1>${user ? 'Мы' : 'Отдельные аккаунты'}</h1>${user ? '<button data-act="logout">Выйти</button>' : ''}</header>
      ${user ? `<p>${esc(user.email)}</p>` : ''}
      <p role="status">${esc(notice)}</p><p role="alert" tabindex="-1"></p>${content}</div>`;
  }
  function signedOut(message = '') {
    const cfg = api.settings();
    paint(`<p>У каждого свой вход. Прежние операции остаются в старом журнале и сюда не переносятся.</p>${cfg ? `<section><h2>Вход в аккаунт</h2><form data-form="auth">
      <label>Электронная почта<input type="email" name="email" autocomplete="username" required></label>
      <label>Пароль<input type="password" name="password" autocomplete="current-password" required></label>
      <button data-main>Войти</button><button value="register">Создать аккаунт</button></form></section>` : ''}
      <section><details ${cfg ? '' : 'open'}><summary>Настройка Supabase</summary>
      <p>Это разовый шаг на каждом устройстве. Администратор настраивает базу один раз и передаёт обоим участникам один и тот же URL и публичный ключ. Не вводите секретный ключ. <a href="https://github.com/vzzndnht4w-ai/solid-octo-fishstick/blob/main/docs/ACCOUNTS-SETUP.md" target="_blank" rel="noopener">Инструкция по настройке базы</a>.</p>
      <form data-form="setup"><label>URL проекта<input type="url" required name="url" value="${esc(cfg?.url)}" placeholder="https://….supabase.co"></label>
      <label>Публичный ключ (publishable или anon)<input name="key" required value="${esc(cfg?.key)}"></label>
      <button data-main>Сохранить настройки</button></form></details></section>
      <a href="?legacy=1">Открыть прежнюю локальную версию</a>`, message);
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
        return signedOut('Сессия истекла. Войдите снова.');
      }
      root.querySelector('[role=status]').textContent = '';
      const alert = root.querySelector('[role=alert]');
      alert.textContent = e.message || 'Ошибка соединения. Повторите попытку.';
      alert.focus();
    } finally { busy = false; root.removeAttribute('aria-busy'); }
  }
  root.onclick = e => {
    const b = e.target.closest('[data-act]');
    if (!b || !user) return;
    run(async () => {
      const act = b.dataset.act;
      if (act === 'logout') {
        paint('', 'Завершаем сеанс…');
        const logout = api.logout();
        user = pair = null; entries = []; scope = 'personal';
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
          api.configure(values.url.trim(), values.key.trim()); return signedOut('Настройки сохранены. Подключение проверится при входе.');
        case 'auth': {
          const method = e.submitter?.value === 'register' ? 'register' : 'login';
          const result = await api[method](values.email.trim(), values.password);
          if (!result && method === 'register') return signedOut('Подтвердите адрес по ссылке из письма и войдите.');
          user = (await api.session())?.user;
          if (!user) return signedOut('Войдите в аккаунт.');
          break;
        }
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
