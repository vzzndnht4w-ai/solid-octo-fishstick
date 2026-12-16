import { ic, av, esc, nameOf, $ } from '../core.js';
import { load as loadInbox, unreadCount } from '../lib/inbox.js';

// Группы меню: [заголовок, цвет плиток, [маршрут, иконка, название, описание]…]
const planGroups = [
  ['На месяц', 'var(--accent)', [
    ['forecast', 'chart', 'Прогноз до зарплаты', 'Доступно на день и ближайшие списания'],
    ['budgets', 'gauge', 'Бюджеты', 'Лимиты и остатки по категориям'],
    ['calendar', 'calendar', 'Календарь платежей', 'Предстоящие списания и подписки'],
    ['recurring', 'refresh', 'Регулярные платежи', 'График доходов и расходов'],
  ]],
  ['Вместе', 'var(--accent)', [
    ['goals', 'target', 'Цели', 'Отложенные деньги и сроки'],
    ['pair', 'users', 'Планы для двоих', 'Покупки, лимиты и согласования'],
    ['date', 'heart', 'Финансовое свидание', 'Еженедельное обсуждение финансов'],
    ['challenges', 'flame', 'Челленджи', 'Совместные привычки и накопления'],
  ]],
  ['Отчёты', 'var(--accent)', [
    ['stats', 'chart', 'Итоги', 'Доходы, расходы и категории'],
    ['insights', 'chart', 'Анализ расходов', 'Сравнение месяцев и годовой отчёт'],
    ['wrapped', 'sparkle', 'Итоги месяца в карточках', 'История вашего месяца'],
  ]],
];

const GROUPS = [
  ['Приложение', 'var(--accent)', [
    ['settings', 'bulb', 'Вид и настройки', 'Тема, валюта, категории и автоблокировка'],
    ['notifications', 'bell', 'Уведомления', 'Напоминания и новости от партнёра'],
    ['inbox', 'bell', 'Что нового', 'Действия партнёра и напоминания'],
  ]],
  ['Подключение и данные', 'var(--accent)', [
    ['sync', 'cloud', 'Синхронизация', 'Общие данные на двух телефонах'],
    ['data', 'download', 'Копии и экспорт', 'Резервная копия и выгрузка операций'],
  ]],
];
function groupsHtml(groups, counts) {
  return groups.map(([title, color, items]) => `<section class="hub-group">
    <h2>${title}</h2>
    <div class="list">${items.map(([route, icon, name, description]) => `<button class="tx" data-go="${route}">
      <span class="tile" style="--h:${color}">${ic(icon)}</span>
      <span class="mid"><b>${name}</b><span class="sub">${description}</span></span>
      ${counts[route] ? `<span class="mcount">${counts[route]}</span>` : ''}
      <span class="muted">${ic('right')}</span>
    </button>`).join('')}</div>
  </section>`).join('');
}

export const plans = {
  render(s) {
    const pair = s.pairPlans.filter(x => x.kind === 'approval' && x.status === 'waiting' && x.author !== s.viewer).length;
    return `<div class="top section-title"><h1>Планы</h1></div><div class="hub">${groupsHtml(planGroups, {pair})}</div>`;
  },
  bind(root, s, a) {
    root.querySelectorAll('[data-go]').forEach(button => { button.onclick = () => a.go(button.dataset.go); });
  },
};

export default {
  render(s) {
    const counts = {
      inbox: unreadCount(loadInbox(s.viewer)),
      manage: s.requests.filter(x => x.author !== s.viewer).length,
      pair: s.pairPlans.filter(x => x.kind === 'approval' && x.status === 'waiting' && x.author !== s.viewer).length,
    };
    return `<div class="top sub"><button class="back" data-back aria-label="Назад">${ic('left')}</button><h1>Настройки приложения</h1></div><div class="hub">
    <button class="card profile-row" data-go="profile"><span class="row" style="justify-content:flex-start;gap:12px">${av(s.viewer)}<span style="text-align:left"><b>${esc(nameOf(s.viewer))}</b><br><span class="muted sm">Мой профиль</span></span></span><span class="muted">${ic('right')}</span></button>
    <a class="account-mode-link" href="?go=secureAccounts"><span>
      <b>Отдельные аккаунты</b><small>Личный вход и общий кошелёк по приглашению</small>
    </span>${ic('right')}</a>
    ${groupsHtml(GROUPS, counts)}
    <button class="ghost" data-switch>${ic('swap')} Войти как ${esc(nameOf(s.viewer === 'max' ? 'dinara' : 'max'))}</button>
    </div>`;
  },
  bind(root, s, a) {
    root.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => a.go(b.dataset.go)));
  },
};
