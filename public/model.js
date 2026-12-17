export const minDate = '1900-01-01';
export const maxDate = '9998-12-31';
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const date = value => new Date(value + 'T12:00:00Z');
const dayMs = 86400000;
export const shift = (value, days) => new Date(+date(value) + days * dayMs).toISOString().slice(0, 10);
export const monday = value => shift(value, -((date(value).getUTCDay() + 6) % 7));
export const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= minDate && value <= maxDate && Number.isFinite(+date(value)) && shift(value, 0) === value;
const short = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const shortDate = value => short.format(date(value)).replace(/\.$/, '');
export function weekLabel(start) {
  const end = shift(start, 6);
  if (start.slice(0, 4) !== end.slice(0, 4)) return shortDate(start) + ' ' + start.slice(0, 4) + ' – ' + shortDate(end) + ' ' + end.slice(0, 4);
  return (start.slice(0, 7) === end.slice(0, 7) ? Number(start.slice(-2)) + '–' : shortDate(start) + ' – ') + shortDate(end) + ' ' + end.slice(0, 4);
}
const currency = new Intl.NumberFormat('ru', { style: 'currency', currency: 'PLN', currencyDisplay: 'narrowSymbol' });
export const money = cents => currency.format(cents / 100);
export function amount(input) {
  const parts = /^(\d{1,9})(?:[,.](\d{1,2}))?$/.exec(input.trim());
  return parts ? Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0')) : 0;
}
const positive = value => Number.isSafeInteger(value) && value > 0;
const identified = value => value && typeof value.id === 'string' && value.id.length > 0 && typeof value.description === 'string' && positive(value.cents);
export const isPot = rule => rule.description.startsWith('POT1|');
export function decodePot(rule) {
  try {
    const [, id, target, weekly, created, encoded] = rule.description.split('|');
    const name = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0)));
    if (id && name && positive(+target) && positive(+weekly) && validDate(created)) return { id, target: +target, weekly: +weekly, created, name, rule };
  } catch { /* Preserve unknown legacy rules in the backup. */ }
  return null;
}
export function encodePot({ id, target, weekly, created, name }) {
  const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(name))).replace(/=+$/, '');
  const description = ['POT1', id, target, weekly, created, encoded].join('|');
  if (description.length > 100) throw new Error('Сократи название копилки.');
  return { id: crypto.randomUUID(), description, day: 31, cents: 1, startsOn: maxDate };
}
export function validate(data) {
  const entries = Array.isArray(data) ? data : data?.entries;
  const subscriptions = Array.isArray(data) ? [] : data?.subscriptions ?? [];
  if (!Array.isArray(entries) || !Array.isArray(subscriptions) ||
      !entries.every(item => identified(item) && ['income', 'expense'].includes(item.type) && validDate(item.date)) ||
      !subscriptions.every(item => identified(item) && Number.isInteger(item.day) && item.day >= 1 && item.day <= 31 && validDate(item.startsOn) && (item.endsBefore == null || validDate(item.endsBefore))) ||
      new Set(entries.map(item => item.id)).size !== entries.length || new Set(subscriptions.map(item => item.id)).size !== subscriptions.length) {
    throw new Error('Файл или ответ облака содержит некорректные записи.');
  }
  return { entries, subscriptions };
}
export function merge(existing, incoming) {
  const ids = new Set(existing.map(item => item.id));
  return [...existing, ...incoming.filter(item => !ids.has(item.id))];
}
export function apply(data, change) {
  const { entries, subscriptions } = data;
  switch (change.action) {
    case 'save': return { subscriptions, entries: [...entries.filter(item => item.id !== change.entry.id), change.entry] };
    case 'delete': return { subscriptions, entries: entries.filter(item => item.id !== change.id) };
    case 'import': return { subscriptions, entries: merge(entries, change.entries) };
    case 'subscription_add': return { entries, subscriptions: merge(subscriptions, [change.rule]) };
    case 'subscription_stop': return { entries, subscriptions: subscriptions.map(rule => rule.id === change.id && !rule.endsBefore ? { ...rule, endsBefore: change.date < rule.startsOn ? rule.startsOn : change.date } : rule) };
    default: throw new Error('Неизвестное действие.');
  }
}
function month(value) { return +value.slice(0, 4) * 12 + +value.slice(5, 7) - 1; }
function charge(index, day) {
  const year = Math.floor(index / 12), monthOfYear = index % 12;
  const last = new Date(Date.UTC(year, monthOfYear + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, monthOfYear, Math.min(last, day))).toISOString().slice(0, 10);
}
function chargesBefore(rule, cutoff) {
  const end = rule.endsBefore && rule.endsBefore < cutoff ? rule.endsBefore : cutoff;
  const first = month(rule.startsOn), last = month(end);
  return Math.max(0, last - first - Number(charge(first, rule.day) < rule.startsOn) + Number(charge(last, rule.day) < end));
}
export function budget(data, start) {
  const rules = data.subscriptions.filter(rule => !isPot(rule));
  const pots = data.subscriptions.filter(rule => isPot(rule) && !rule.endsBefore).map(decodePot).filter(Boolean);
  let carry = data.entries.filter(entry => entry.date < start).reduce((sum, entry) => sum + (entry.type === 'income' ? entry.cents : -entry.cents), 0);
  carry -= rules.reduce((sum, rule) => sum + rule.cents * chargesBefore(rule, start), 0);
  const weeks = [];
  let balance = carry;
  for (let i = 0; i < 8; i++) {
    const first = shift(start, 7 * i), last = shift(first, 6);
    if (!validDate(first)) break;
    const items = data.entries.filter(item => item.date >= first && item.date <= last).reverse();
    let subscriptions = 0;
    for (const rule of rules) {
      for (let index = month(first); index <= month(last); index++) {
        const day = charge(index, rule.day);
        if (day < first || day > last || day < rule.startsOn || (rule.endsBefore && day >= rule.endsBefore)) continue;
        subscriptions += rule.cents;
        items.push({ ...rule, date: day, type: 'expense', scheduled: true });
      }
    }
    items.sort((a, b) => b.date.localeCompare(a.date));
    const income = items.reduce((sum, item) => sum + (item.type === 'income' ? item.cents : 0), 0);
    const expense = items.reduce((sum, item) => sum + (item.type === 'expense' ? item.cents : 0), 0);
    balance += income - expense - pots.filter(pot => pot.created <= first).reduce((sum, pot) => sum + pot.weekly, 0);
    weeks.push({ first, items, income, expense, balance, subscriptions });
  }
  return { carry, weeks, pots, rules };
}
export function savedInPot(pot) {
  return pot.weekly * Math.max(0, Math.floor((+date(monday(today())) - +date(monday(pot.created))) / (7 * dayMs)) + 1);
}
