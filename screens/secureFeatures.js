// Проверка доступности дополняет серверные права, но не заменяет их.
export const featureLabels = Object.freeze({
  wallets:'Счета',transfers:'Переводы',adjustments:'Сверка остатков',categories:'Категории',budgets:'Бюджеты',goals:'Цели',schedules:'Календарь платежей и регулярные планы',purchase_plans:'Планы для двоих','financial-date':'Финансовое свидание',challenges:'Челленджи',
});

export function normalizeFeatures(value) {
  const has = key => Object.hasOwn(value ?? {}, key) && value[key] === true;
  const wallets = has('wallets'), categories = wallets && has('categories');
  return {
    wallets, transfers:wallets && has('transfers'), adjustments:wallets && has('adjustments'),
    categories, budgets:categories && has('budgets'), goals:has('goals'), schedules:has('schedules'), purchase_plans:has('purchase_plans'), 'financial-date':has('financial-date'), challenges:has('challenges'),
  };
}

export function rpcFeature(name) {
  if (name.startsWith('wallet_adjust')) return 'adjustments';
  if (name.startsWith('wallet_') || name === 'entry_save_with_wallet') return 'wallets';
  if (name.startsWith('transfer_')) return 'transfers';
  if (name.startsWith('category_') || name === 'entry_save_with_category') return 'categories';
  if (name.startsWith('budget_')) return 'budgets';
  if (name.startsWith('schedule_')) return 'schedules';
  if (name.startsWith('financial_date_')) return 'financial-date';
  if (name.startsWith('challenge_')) return 'challenges';
  if (name.startsWith('goal_')) return 'goals';
  if (name === 'purchase_plan_list' || name === 'purchase_plan_apply') return 'purchase_plans';
}
