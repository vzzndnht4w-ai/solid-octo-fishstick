import { isSecret } from './tools.js';

export function batchEdit(s, ids, patch) {
  const chosen = new Set(ids);
  const items = s.txs.filter(t => chosen.has(t.id));
  if (!items.length || items.length !== chosen.size) throw Error('Выбор изменился. Выберите операции заново.');
  if (items.some(t => isSecret(t,s.viewer) || !['expense','income'].includes(t.type)))
    throw Error('Изменять вместе можно доступные доходы и расходы');
  if (patch.category && items.some(t=>t.type !== items[0].type)) throw Error('Выберите один тип операций для смены категории');
  if (!patch.category && !patch.date && !patch.note) throw Error('Укажите, что изменить');
  if (patch.date && (!/^\d{4}-\d{2}-\d{2}$/.test(patch.date) || !Number.isFinite(Date.parse(patch.date)) ||
      new Date(patch.date).toISOString().slice(0,10) !== patch.date)) throw Error('Проверьте дату');
  if (patch.date && items.some(t=>t.recurringId)) throw Error('Дату регулярного платежа меняйте отдельно');
  for (const t of items) {
    if (patch.category) t.category = patch.category;
    if (patch.date) t.date = patch.date;
    if (patch.note) t.note = patch.note;
  }
}
