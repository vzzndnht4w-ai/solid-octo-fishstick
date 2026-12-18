import { ic, registerIcons } from '../icons.js';
import '../lib/play-icons.js';
import '../lib/profile-icons.js';

registerIcons({bell:'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4'});

const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;');

export function secureDock(page, canWallets, canAdd) {
  const tab = (key,icon,label,extra = '') => `<button type="button" class="${page === key ? 'on' : ''}" ${page === key ? 'aria-current="page"' : ''}
    data-act="${key}" aria-label="${label}" ${extra}>${ic(icon)}<span>${label}</span></button>`;
  return `<div class="dock"><div class="nav-brand" aria-hidden="true">Мы</div>
    ${tab('home','home','Главная')}${tab('operations','list','Операции')}
    <button class="plus" type="button" data-act="new" aria-label="Добавить операцию" ${canAdd ? '' : 'disabled'}>${ic('plus')}<span>Добавить</span></button>
    ${tab('wallets','card','Счета',`data-feature="wallets" ${canWallets ? '' : 'disabled'}`)}${tab('plans','calendar','Планы')}</div>`;
}

export function secureHeader(page, user, pair, menuOpen) {
  if (!user) return '<header><h1 id="sa-title" tabindex="-1">Отдельные аккаунты</h1></header>';
  const title = page === 'plans' ? 'Планы' : page === 'operations' ? 'Операции' : 'Мы';
  const self = esc(Array.from(user.email || '')[0]?.toLocaleUpperCase('ru') || 'Я');
  const avatars = page === 'home'
    ? `<button class="bell sa-screen-bell" type="button" disabled aria-label="Уведомления пока недоступны" title="Уведомления пока недоступны">${ic('bell')}</button><span class="pair-switch sa-avatars"><span class="av max" role="img" aria-label="Вы">${self}</span>${pair?.members >= 2 ? `<span class="av dinara" role="img" aria-label="Партнёр">${ic('user')}</span>` : ''}</span>` : '';
  return `<header class="top sa-shell-top"><h1 id="sa-title" tabindex="-1"${title === 'Мы' ? ' class="wordmark"' : ''}>${title}</h1>
    <div class="sa-head-actions">${avatars}
    <details class="sa-account-menu"${menuOpen ? ' open' : ''}>
      <summary aria-label="Аккаунт и настройки" title="Аккаунт и настройки">${ic('more')}</summary>
      <div class="sa-account-card">
        <p><b>${user.email ? esc(user.email) : 'Вход по телефону'}</b></p>
        <button type="button" data-act="trash">Корзина</button>
        <p aria-live="polite" data-secure-features></p>
        <button type="button" data-act="feature-refresh">Проверить дополнительные разделы</button>
        <button type="button" data-act="logout">Выйти</button>
      </div>
    </details></div></header>`;
}

const groups = [
  ['На месяц', [
    ['forecast','chart','Прогноз до зарплаты','Сценарий по будущим операциям'],
    ['budgets','gauge','Бюджеты','Лимиты и остатки по категориям'],
    ['schedules','calendar','Календарь платежей','Предстоящие списания и подписки'],
    ['recurring','refresh','Регулярные платежи','Ежемесячные планы без автопроводки'],
  ]],
  ['Вместе', [
    ['goals','target','Цели','Целевые суммы и сроки'],
    ['pair-plans','users','Планы для двоих','Предложения покупок и согласования'],
    ['financial-date','heart','Финансовое свидание','Еженедельное обсуждение финансов'],
    ['challenges','flame','Челленджи','Совместные привычки и отметки'],
  ]],
  ['Отчёты', [
    ['stats','chart','Итоги','Доходы, расходы и категории'],
    ['insights','chart','Анализ расходов','Сравнение месяцев и годовой отчёт'],
    ['wrapped','sparkle','Итоги месяца в карточках','История вашего месяца'],
  ]],
];

// A row only becomes a control once the client screen is wired, independent of server rollout.
export function securePlanGroups(installed, featureEnabled, clientOnly = new Set()) {
  return `<div class="hub sa-plan-hub">${groups.map(([group,items],i) =>
    `<section class="hub-group" aria-labelledby="sa-plan-${i}"><h2 id="sa-plan-${i}">${group}</h2><ul class="list">
      ${items.map(([action,icon,label,description]) => {
        const feature = action === 'recurring' ? 'schedules' : action === 'pair-plans' ? 'purchase_plans' : action;
        const ready = installed.has(action), descriptionId = `sa-plan-desc-${action}`;
        const details = `<span class="tile" aria-hidden="true">${ic(icon)}</span><span class="mid"><b>${label}</b>
          <span class="sub" id="${descriptionId}"><span class="sa-plan-copy">${description}</span><small${ready ? ' data-when-disabled' : ''}><span class="sa-visually-hidden"> · </span>Пока недоступно</small></span></span>`;
        if (!ready) return `<li><div class="tx sa-plan-unavailable">${details}<span class="muted" aria-hidden="true">${ic('lock')}</span></div></li>`;
        return `<li><button type="button" class="tx" data-act="${action}" ${clientOnly.has(action) ? '' : `data-feature="${feature}"`} aria-label="${label}"
          aria-describedby="${descriptionId}" ${featureEnabled(feature) ? '' : 'disabled'}>${details}
          <span class="sa-plan-next muted" aria-hidden="true">${ic('right')}</span></button></li>`;
      }).join('')}</ul></section>`).join('')}</div>`;
}

export function summarizeWallets(wallets, scope, userId, paired) {
  if (!Array.isArray(wallets) || !userId || (scope !== 'personal' && !(scope === 'shared' && paired))) return null;
  const visible = wallets.filter(w => w?.scope === scope && !w.archived_at && (scope === 'shared' || w.owner === userId));
  if (!visible.length || visible.some(w => typeof w.balance !== 'string' || !/^-?\d+$/.test(w.balance))) return null;
  const parts = new Map(), label = {card:'На карте', cash:'Наличные', other:'Другие счета'};
  let total = 0n;
  for (const w of visible) {
    const value = BigInt(w.balance), kind = Object.hasOwn(label,w.kind) ? w.kind : 'other';
    total += value;
    parts.set(kind,(parts.get(kind) ?? 0n) + value);
  }
  return {total, parts:[...parts].map(([kind,value]) => [label[kind],value])};
}

export function secureStatement(summary, scope, hidden, format, fallback) {
  if (!summary) return `<section class="sa-statement-empty"><p>${esc(fallback)}</p></section>`;
  const label = scope === 'shared' ? 'Общий баланс' : 'Личный баланс';
  const amount = hidden ? '••••••' : format(summary.total.toString());
  return `<section class="hero sa-statement" aria-labelledby="sa-statement-title">
    <div class="hl"><h2 id="sa-statement-title">${label}</h2><button class="eye" type="button" data-act="toggle-balance"
      aria-label="${hidden ? 'Показать остатки' : 'Скрыть остатки'}">${ic(hidden ? 'eyeoff' : 'eye')}</button></div>
    ${hidden ? '<p class="sa-visually-hidden">Остатки скрыты</p>' : ''}
    <div class="bal${amount.length > 12 ? ' compact' : ''}"${hidden ? ' aria-hidden="true"' : ''}>${amount}</div>
    ${hidden || summary.parts.length < 2 ? '' : `<div class="sa-statement-breakdown">${summary.parts.map(([name,value]) => `<div><span>${name}</span><b>${format(value.toString())}</b></div>`).join('')}</div>`}
    <p>Остатки на активных счетах</p></section>`;
}
