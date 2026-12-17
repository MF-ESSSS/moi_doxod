import { amount, validDate } from './model.js';

function splitCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (char === ';' || char === '\n')) {
      row.push(field.trim());
      field = '';
      if (char === '\n') { rows.push(row); row = []; }
    } else field += char;
  }
  if (quoted) throw new Error('В CSV есть незакрытые кавычки.');
  if (row.length || field.trim()) rows.push([...row, field.trim()]);
  return rows;
}
const normalize = text => text.replace(/^#\s*/, '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
export async function parseBank(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { text = new TextDecoder('windows-1250').decode(bytes); }
  const rows = splitCsv(text);
  const header = rows.findIndex(row => row.map(normalize).some(value => value === 'data operacji') && row.map(normalize).some(value => value.startsWith('kwota')));
  if (header < 0) throw new Error('Нужен CSV mBank с колонками Data operacji и Kwota.');
  const columns = rows[header].map(normalize);
  const dateAt = columns.indexOf('data operacji');
  const amountAt = columns.findIndex(value => value.startsWith('kwota'));
  const descAt = columns.findIndex(value => ['opis operacji', 'tytul', 'opis'].includes(value));
  const currencyAt = columns.indexOf('waluta');
  const occurrences = new Map(), transactions = [];
  for (const row of rows.slice(header + 1)) {
    if (row.every(value => !value)) continue;
    const date = row[dateAt]?.replace(/^(\d\d)\.(\d\d)\.(\d{4})$/, '$3-$2-$1');
    if (row[0]?.startsWith('#') && !validDate(date)) continue;
    const number = (row[amountAt] ?? '').replace(/\s/g, '').replace(/PLN$/i, '');
    if ((currencyAt >= 0 && row[currencyAt] && !/^PLN$/i.test(row[currencyAt])) || !validDate(date)) throw new Error('В CSV есть строка с некорректной датой или валютой.');
    const cents = amount(number.replace(/^[+−-]/, ''));
    if (!cents) throw new Error('В CSV есть некорректная сумма.');
    const description = (row[descAt] || 'Операция mBank').slice(0, 100);
    const type = /^[−-]/.test(number) ? 'expense' : 'income';
    const key = JSON.stringify([date, cents, type, description]);
    const count = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, count);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key + ':' + count)));
    const id = Array.from(digest.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
    transactions.push({ id, date, cents, type, description });
  }
  if (!transactions.length) throw new Error('В CSV нет транзакций.');
  return transactions;
}
