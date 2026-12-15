// Блоки главной, которые можно скрыть. Выбор хранится в настройках этого телефона отдельно для каждого:
// settings.homeHidden = { max: ['fairness'], dinara: [] }. Баланс и строка долга показываются всегда.
export const HOME_BLOCKS = [
  ['forecast', 'До зарплаты', 'Доступная сумма на день'],
  ['chart', 'Динамика', 'График общего баланса'],
  ['people', 'За месяц', 'Сколько заработал и потратил каждый'],
  ['goals', 'Цели', ''],
  ['savings', 'Накопления', ''],
  ['budgets', 'Бюджеты', ''],
  ['upcoming', 'Ближайшие 7 дней', 'Регулярные платежи на неделю'],
  ['recent', 'Последние операции', ''],
  ['quick', 'Быстро добавить', 'Шаблоны в одно касание'],
  ['insights', 'Замечено', 'Наблюдения о тратах'],
  ['fairness', 'Справедливость', 'Вклады по сравнению с доходами'],
  ['streaks', 'Челленджи', ''],
];
const IDS = new Set(HOME_BLOCKS.map((b) => b[0]));

/** Скрытые блоки для человека: только известные id, без повторов. */
export function hiddenBlocks(settings, viewer) {
  const list = settings?.homeHidden?.[viewer];
  return Array.isArray(list) ? [...new Set(list.filter((id) => IDS.has(id)))] : [];
}

/** Показать или скрыть блок (меняет settings на месте). */
export function setBlock(settings, viewer, id, show) {
  if (!IDS.has(id) || (viewer !== 'max' && viewer !== 'dinara')) return;
  const cur = hiddenBlocks(settings, viewer).filter((x) => x !== id);
  if (!show) cur.push(id);
  const old = settings.homeHidden && typeof settings.homeHidden === 'object' ? settings.homeHidden : {};
  settings.homeHidden = { ...old, [viewer]: cur };
}

export const DEFAULT_ORDER = ['forecast','budgets','upcoming','recent','goals','savings','chart','people','quick','insights','fairness','streaks'];
export function orderedBlocks(settings, viewer) {
  const preferred = settings?.homeOrder?.[viewer];
  return [...new Set([...(Array.isArray(preferred) ? preferred : []), ...DEFAULT_ORDER])].filter(id => IDS.has(id));
}
export function moveBlock(settings, viewer, id, index) {
  const order = orderedBlocks(settings,viewer);
  const old = order.indexOf(id);
  if (old < 0 || index < 0 || index >= order.length) return;
  order.splice(old,1);
  order.splice(index,0,id);
  settings.homeOrder = { ...settings.homeOrder, [viewer]: order };
}
