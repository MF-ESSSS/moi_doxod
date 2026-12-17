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
function decodePot(rule) {
  if (rule.endsBefore) return null;
  try {
    const parts = rule.description.split('|');
    if (parts[1] === 'v2') {
      const [, , id, start, revision, target, weekly, ...nameParts] = parts;
      const name = nameParts.join('|');
      if (!id || !validDate(start) || !/^[0-9a-z]+$/.test(revision)) return null;
      if (target === '~' && !weekly && !name) return { id, start, revision, stopped: true, rule };
      if (!/^~[0-9a-z]+$/.test(target) || !/^[0-9a-z]+$/.test(weekly)) return null;
      const goal = parseInt(target.slice(1), 36), deposit = parseInt(weekly, 36);
      if (name && positive(goal) && positive(deposit)) return { id, start, revision, target: goal, weekly: deposit, name, rule };
      return null;
    }
    const [, id, target, weekly, created, encoded] = parts;
    const name = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0)));
    if (id && name && positive(+target) && positive(+weekly) && validDate(created)) return { id, target: +target, weekly: +weekly, start: monday(created), revision: '', name, rule };
  } catch { /* Preserve unknown legacy rules in the backup. */ }
  return null;
}
export function encodePot({ id, target, weekly, start, name, stopped = false }) {
  const revision = Date.now().toString(36);
  // The marker makes older clients skip versions they cannot decode as a legacy pot.
  const details = stopped ? ['~', '', ''] : ['~' + target.toString(36), weekly.toString(36), name];
  const description = ['POT1', 'v2', id, start, revision, ...details].join('|');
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
function potSchedules(subscriptions) {
  const schedules = new Map();
  for (const rule of subscriptions.filter(isPot)) {
    const version = decodePot(rule);
    if (!version) continue;
    if (!schedules.has(version.id)) schedules.set(version.id, []);
    schedules.get(version.id).push(version);
  }
  for (const versions of schedules.values()) {
    versions.sort((a, b) => a.start.localeCompare(b.start) || a.revision.localeCompare(b.revision) || a.rule.id.localeCompare(b.rule.id));
  }
  return [...schedules.values()];
}
function savedBefore(versions, cutoff) {
  let saved = 0;
  for (const [index, version] of versions.entries()) {
    if (version.start >= cutoff) break;
    if (version.stopped) continue;
    const next = versions[index + 1]?.start;
    const end = next && next < cutoff ? next : cutoff;
    const weeks = Math.round((+date(end) - +date(version.start)) / (7 * dayMs));
    saved += Math.min(weeks * version.weekly, Math.max(0, version.target - saved));
  }
  return saved;
}
export function budget(data, start) {
  const rules = data.subscriptions.filter(rule => !isPot(rule));
  const schedules = potSchedules(data.subscriptions);
  const nextWeek = shift(monday(today()), 7);
  const pots = schedules.map(versions => ({ ...versions.at(-1), saved: savedBefore(versions, nextWeek) })).filter(pot => !pot.stopped);
  let carry = data.entries.filter(entry => entry.date < start).reduce((sum, entry) => sum + (entry.type === 'income' ? entry.cents : -entry.cents), 0);
  carry -= rules.reduce((sum, rule) => sum + rule.cents * chargesBefore(rule, start), 0);
  let saved = schedules.map(versions => savedBefore(versions, start));
  carry -= saved.reduce((sum, cents) => sum + cents, 0);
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
        items.push({ ...rule, date: day, type: 'expense', scheduled: 'subscription' });
      }
    }
    let deposits = 0;
    const cutoff = shift(first, 7);
    saved = schedules.map((versions, index) => {
      const total = savedBefore(versions, cutoff);
      const cents = total - saved[index];
      if (cents > 0) {
        const version = versions.findLast(item => item.start <= first);
        items.push({ date: first, description: version.name, cents, type: 'expense', scheduled: 'pot' });
        deposits += cents;
      }
      return total;
    });
    items.sort((a, b) => b.date.localeCompare(a.date));
    const income = items.reduce((sum, item) => sum + (item.type === 'income' ? item.cents : 0), 0);
    const expense = items.reduce((sum, item) => sum + (item.type === 'expense' ? item.cents : 0), 0);
    balance += income - expense;
    weeks.push({ first, items, income, expense, balance, subscriptions, deposits });
  }
  return { carry, weeks, pots, rules };
}
