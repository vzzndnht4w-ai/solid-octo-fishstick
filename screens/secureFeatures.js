// Проверка доступности дополняет серверные права, но не заменяет их.
export const featureLabels = Object.freeze({
  wallets:'Счета',transfers:'Переводы',adjustments:'Сверка остатков',categories:'Категории',budgets:'Бюджеты',goals:'Цели',schedules:'Календарь платежей и регулярные планы',
});

export function normalizeFeatures(value) {
  const has = key => Object.hasOwn(value ?? {}, key) && value[key] === true;
  const wallets = has('wallets'), categories = wallets && has('categories');
  return {
    wallets, transfers:wallets && has('transfers'), adjustments:wallets && has('adjustments'),
    categories, budgets:categories && has('budgets'), goals:has('goals'), schedules:has('schedules'),
  };
}

export function rpcFeature(name) {
  if (name.startsWith('wallet_adjust')) return 'adjustments';
  if (name.startsWith('wallet_') || name === 'entry_save_with_wallet') return 'wallets';
  if (name.startsWith('transfer_')) return 'transfers';
  if (name.startsWith('category_') || name === 'entry_save_with_category') return 'categories';
  if (name.startsWith('budget_')) return 'budgets';
  if (name.startsWith('schedule_')) return 'schedules';
  if (name.startsWith('goal_')) return 'goals';
}
