import { amount, apply, budget, encodePot, merge, monday, money, shift, shortDate, today, validDate, validate, weekLabel } from './model.js?v=pots';
import { parseBank } from './bank.js';
const $ = id => document.getElementById(id);
const form = $('entry'), entryDialog = $('entry-dialog'), syncDialog = $('sync-dialog');
const localKey = 'soprano.local.v1', cloudKey = 'snezhny-byudzhet.sync.v1';
const empty = { entries: [], subscriptions: [] };
const codePattern = /^[a-f0-9]{48}$/;
let local = empty, session = null, storageError = false, busy = false;
let week = monday(today()), selected = new Map(), draft = null, editingPot = null, potDraft = null;
const data = () => session ?? local;
function message(id, text = '') { $(id).textContent = text; $(id).hidden = !text; }
function element(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
function button(text, action, className) {
  const node = element('button', text, className);
  node.type = 'button';
  node.onclick = action;
  return node;
}
function load() {
  try {
    const raw = localStorage.getItem(localKey);
    local = validate(raw ? JSON.parse(raw) : {
      entries: JSON.parse(localStorage.getItem('snezhny-byudzhet.entries.v1') ?? '[]'),
      subscriptions: JSON.parse(localStorage.getItem('snezhny-byudzhet.subscriptions.v1') ?? '[]')
    });
    const cached = JSON.parse(localStorage.getItem(cloudKey));
    session = codePattern.test(cached?.code) ? { code: cached.code, ...validate(cached) } : null;
    storageError = false;
  } catch { storageError = true; }
}
function saveLocal(updated) {
  if (storageError) throw new Error('Хранилище браузера недоступно.');
  localStorage.setItem(localKey, JSON.stringify(updated));
  local = updated;
}
function saveCloud(code, updated) {
  session = { code, ...updated };
  try { localStorage.setItem(cloudKey, JSON.stringify(session)); storageError = false; }
  catch { storageError = true; }
}
async function request(code, change) {
  const headers = { Authorization: 'Bearer ' + code };
  if (change) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/budget', { headers, method: change ? 'POST' : 'GET', body: change ? JSON.stringify(change) : undefined, cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (response.status === 404 || response.status === 401) throw new Error('Облако не нашло бюджет с этим кодом.');
  if (response.status === 409) {
    const error = new Error('Бюджет одновременно обновился. Попробуй сохранить ещё раз.');
    error.status = response.status;
    throw error;
  }
  if (!response.ok) throw new Error('Облако не подтвердило запрос (' + response.status + ').');
  return validate(await response.json());
}
async function addCloudRule(code, action) {
  const { rule } = action;
  const delays = [150, 350, 750];
  for (let attempt = 0; ; attempt++) {
    try {
      return await request(code, action);
    } catch (error) {
      if (error.status !== 409) throw error;

      // Another request can have committed the rule before this response arrived.
      const current = await request(code);
      const existing = current.subscriptions.find(item => item.id === rule.id);
      if (existing && ['description', 'day', 'cents', 'startsOn'].every(key => existing[key] === rule[key])) return current;
      if (attempt === delays.length) throw error;
      await new Promise(resolve => setTimeout(resolve, delays[attempt] + Math.random() * 100));
    }
  }
}
async function operation(errorId, task) {
  if (busy) return false;
  busy = true;
  message(errorId);
  try { await task(); render(); return true; }
  catch (error) { message(errorId, error.message); return false; }
  finally { busy = false; }
}
async function change(action) {
  if (!session) { saveLocal(apply(local, action)); return; }
  const { code } = session;
  const updated = action.action === 'subscription_add' ? await addCloudRule(code, action) : await request(code, action);
  saveCloud(code, updated);
}
async function restore(incoming) {
  if (!session) {
    saveLocal({ entries: merge(local.entries, incoming.entries), subscriptions: merge(local.subscriptions, incoming.subscriptions) });
    return;
  }
  const { code } = session;
  saveCloud(code, await request(code));
  const additions = merge(session.entries, incoming.entries).slice(session.entries.length);
  if (additions.length) await change({ action: 'import', entries: additions });
  for (const rule of incoming.subscriptions) {
    if (session.subscriptions.some(item => item.id === rule.id)) continue;
    await change({ action: 'subscription_add', rule });
    if (rule.endsBefore) await change({ action: 'subscription_stop', id: rule.id, date: rule.endsBefore });
  }
}
function navigate(date) { if (validDate(date)) { week = monday(date); render(); } }
function renderWeeks(label) {
  $('week-title').textContent = label;
  $('summary-date').textContent = label;
  $('jump').value = week;
  $('previous').disabled = !validDate(shift(week, -7));
  $('next').disabled = !validDate(shift(week, 7));
  const tabs = [-2, -1, 0, 1, 2].map(offset => {
    const start = shift(week, offset * 7);
    if (!validDate(start)) return null;
    const tab = button(weekLabel(start), () => { navigate(start); $('weeks').querySelector('[aria-pressed="true"]')?.focus(); }, Math.abs(offset) === 2 ? 'outer' : '');
    tab.setAttribute('aria-pressed', String(offset === 0));
    if (start === monday(today())) tab.append(element('small', 'Эта неделя'));
    return tab;
  });
  $('weeks').replaceChildren(...tabs.filter(Boolean));
}
function updateBatch() {
  $('batch').disabled = selected.size === 0;
  $('batch').textContent = selected.size ? 'Добавить запись · недель: ' + selected.size : 'Добавить в выбранные недели';
}
function renderPlan(weeks) {
  const rows = weeks.map(item => {
    const row = element('tr'), title = element('th');
    title.scope = 'row';
    const check = element('input');
    check.type = 'checkbox';
    check.checked = selected.has(item.first);
    check.setAttribute('aria-label', 'Выбрать неделю ' + weekLabel(item.first));
    check.onchange = () => {
      if (check.checked) selected.set(item.first, crypto.randomUUID());
      else selected.delete(item.first);
      updateBatch();
    };
    title.append(check, button(weekLabel(item.first), () => { navigate(item.first); openEntry(); }, 'plan-date'), element('small', 'ЗП · пт, ' + shortDate(shift(item.first, 4))));
    row.append(title);
    for (const key of ['income', 'expense', 'balance']) {
      const cell = element('td', money(item[key]), item[key] < 0 ? 'negative' : key);
      if (key === 'expense' && item.subscriptions) cell.append(element('small', 'Подписки ' + money(item.subscriptions)));
      if (key === 'expense' && item.deposits) cell.append(element('small', 'Копилки ' + money(item.deposits)));
      row.append(cell);
    }
    return row;
  });
  $('plan').replaceChildren(...rows);
  updateBatch();
}
function renderRecords(items) {
  $('count').textContent = items.length;
  $('empty').hidden = Boolean(items.length);
  $('entries').replaceChildren(...items.map(item => {
    const line = element('li');
    const row = item.scheduled ? element('div', '', 'row') : button('', () => openEntry(item), 'list-button');
    const title = element('span', item.description);
    const category = { subscription: ' · Подписка', pot: ' · Взнос в копилку' };
    title.append(element('small', shortDate(item.date) + (category[item.scheduled] ?? '')));
    row.append(title, element('strong', (item.type === 'income' ? '+' : '−') + money(item.cents), item.type));
    line.append(row);
    return line;
  }));
}
function renderRules(rules, pots) {
  $('subscriptions').replaceChildren(...rules.filter(rule => !rule.endsBefore).map(rule => {
    const row = element('li', '', 'row'), title = element('span', rule.description);
    title.append(element('small', rule.day + '-е число каждого месяца · ' + money(rule.cents)));
    const stop = button('Остановить', () => stopRule(rule, 'subscription-error'));
    stop.setAttribute('aria-label', 'Остановить подписку «' + rule.description + '»');
    row.append(title, stop);
    return row;
  }));
  $('pots').replaceChildren(...pots.map(pot => {
    const card = element('article', '', 'pot-card');
    const header = element('div', '', 'pot-header');
    const percent = Math.min(100, Math.floor(pot.saved * 100 / pot.target));
    header.append(element('h3', pot.name), element('span', percent + '%', 'pot-percent'));
    const progress = element('progress', '', 'pot-progress');
    progress.max = 100;
    progress.value = percent;
    progress.setAttribute('aria-label', 'Накоплено в копилке «' + pot.name + '»');
    const amounts = element('div', '', 'pot-amounts');
    amounts.append(element('strong', money(pot.saved) + ' накоплено'), element('span', 'Цель ' + money(pot.target)));
    const status = percent === 100 ? 'Цель достигнута' : money(pot.weekly) + ' в неделю';
    const actions = element('div', '', 'actions');
    actions.append(button('Изменить', () => editPot(pot)), button('Закрыть', () => {
      if (!busy && confirm('Закрыть копилку? Прошлые взносы сохранятся в расходах.')) {
        const rule = encodePot({ id: pot.id, start: shift(monday(today()), 7), stopped: true });
        void closePot(pot, rule);
      }
    }));
    card.append(header, amounts, progress, element('p', status, 'pot-status'), actions);
    return card;
  }));
}
function render() {
  const { carry, weeks, rules, pots } = budget(data(), week), current = weeks[0];
  renderWeeks(weekLabel(week));
  renderPlan(weeks);
  renderRecords(current.items);
  renderRules(rules, pots);
  for (const key of ['income', 'expense', 'balance']) $(key).textContent = money(current[key]);
  $('balance').classList.toggle('negative', current.balance < 0);
  $('carry').textContent = 'На начало недели ' + money(carry);
  $('closing').textContent = 'Общий баланс ' + money(current.balance);
  $('closing').classList.toggle('negative', current.balance < 0);
  const peak = Math.max(current.income, current.expense, Math.abs(current.balance), 1);
  $('chart').replaceChildren(...Object.entries({ income: 'Получено', expense: 'Потрачено', balance: 'Остаток с переносом' }).map(([key, label]) => {
    const column = element('div', '', 'chart-column ' + key), track = element('div', '', 'chart-track'), bar = element('i', '', 'chart-bar');
    bar.style.height = Math.abs(current[key]) * 100 / peak + '%';
    track.setAttribute('aria-hidden', 'true');
    track.append(bar);
    column.append(track, element('strong', money(current[key])), element('small', label));
    return column;
  }));
  $('sync-open').textContent = storageError ? 'Хранилище недоступно' : session ? 'Облако подключено' : 'Синхронизация';
  $('sync-open').classList.toggle('connected', Boolean(session) && !storageError);
  $('sync-connected').hidden = !session;
  $('sync-setup').hidden = Boolean(session);
  $('sync-code').value = session?.code ?? '';
}
const plannedDate = (week, type) => type === 'income' ? shift(week, 4) : week;
function refreshDate() {
  const f = form.elements, type = f.type.value;
  if (draft.weeks) {
    message('batch-note', 'Даты записей: ' + [...draft.weeks.keys()].sort().map(first => shortDate(plannedDate(first, type))).join(', '));
  } else if (!draft.existing && !draft.manual) {
    const suggested = type === 'expense' && week === monday(today()) ? today() : plannedDate(week, type);
    f.date.value = validDate(suggested) ? suggested : week;
  }
}
function openEntry(existing = null, weeks = null) {
  draft = { id: existing?.id ?? crypto.randomUUID(), existing, weeks, manual: false };
  form.reset();
  message('entry-error');
  message('batch-note');
  const f = form.elements;
  $('entry-title').textContent = existing ? 'Изменить запись' : weeks ? 'Запись на несколько недель' : 'Новая запись';
  $('delete').hidden = !existing;
  $('entry-date').hidden = Boolean(weeks);
  f.date.disabled = Boolean(weeks);
  f.type.value = existing?.type ?? 'income';
  f.description.value = existing?.description ?? '';
  f.amount.value = existing ? (existing.cents / 100).toFixed(2).replace('.', ',') : '';
  f.date.value = existing?.date ?? '';
  refreshDate();
  entryDialog.showModal();
  f.description.focus();
}
form.onchange = event => {
  if (event.target.name === 'date') draft.manual = true;
  if (event.target.name === 'type') refreshDate();
};
form.onsubmit = async event => {
  event.preventDefault();
  const f = form.elements, description = f.description.value.trim(), cents = amount(f.amount.value), type = f.type.value;
  if (!description || !cents) { message('entry-error', 'Укажи описание и сумму больше нуля.'); return; }
  const entry = { id: draft.id, description, cents, type, date: f.date.value };
  const entries = draft.weeks && [...draft.weeks].map(([first, id]) => ({ ...entry, id, date: plannedDate(first, type) }));
  if (!(entries ?? [entry]).every(item => validDate(item.date))) { message('entry-error', 'Проверь даты записей.'); return; }
  const updated = await operation('entry-error', () => change(entries ? { action: 'import', entries } : { action: 'save', entry }));
  if (!updated) return;
  if (entries) { for (const first of draft.weeks.keys()) selected.delete(first); render(); }
  else navigate(entry.date);
  entryDialog.close();
  message('announcement', 'Записи сохранены.');
};
$('delete').onclick = async () => {
  if (!busy && confirm('Удалить эту запись?') && await operation('entry-error', () => change({ action: 'delete', id: draft.id }))) entryDialog.close();
};
function stopRule(rule, error) { return operation(error, () => change({ action: 'subscription_stop', id: rule.id, date: today() })); }
$('subscription').onsubmit = async event => {
  event.preventDefault();
  const fields = event.currentTarget.elements;
  const description = fields.description.value.trim(), cents = amount(fields.amount.value), day = Number(fields.day.value);
  if (!description || !cents || !Number.isInteger(day) || day < 1 || day > 31) { message('subscription-error', 'Проверь название, день и сумму.'); return; }
  if (await operation('subscription-error', () => change({ action: 'subscription_add', rule: { id: crypto.randomUUID(), description, cents, day, startsOn: today() } }))) $('subscription').reset();
};
function editPot(pot) {
  if (busy) return;
  editingPot = pot;
  potDraft = null;
  const f = $('pot').elements;
  $('pot').reset();
  if (pot) { f.description.value = pot.name; f.target.value = (pot.target / 100).toFixed(2); f.weekly.value = (pot.weekly / 100).toFixed(2); f.description.focus(); }
  $('save-pot').textContent = pot ? 'Сохранить копилку' : 'Создать копилку';
  $('cancel-pot').hidden = !pot;
  message('pot-edit-note', pot ? 'Новые условия начнут действовать со следующей недели.' : '');
}
async function closePot(pot, rule) {
  const closed = await operation('pot-error', () => change({ action: 'subscription_add', rule }));
  if (closed && editingPot?.id === pot.id) editPot(null);
}
$('cancel-pot').onclick = () => editPot(null);
$('pot').onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  const f = $('pot').elements, name = f.description.value.trim(), target = amount(f.target.value), weekly = amount(f.weekly.value);
  if (!name || !target || !weekly) { message('pot-error', 'Проверь название и суммы.'); return; }
  if (await operation('pot-error', async () => {
    const currentWeek = monday(today());
    const start = editingPot ? shift(currentWeek, 7) : currentWeek;
    const fingerprint = JSON.stringify([editingPot?.id, start, name, target, weekly]);
    if (potDraft?.fingerprint !== fingerprint) {
      const id = editingPot?.id ?? crypto.randomUUID().replaceAll('-', '').slice(0, 18);
      potDraft = { fingerprint, rule: encodePot({ id, start, name, target, weekly }) };
    }
    await change({ action: 'subscription_add', rule: potDraft.rule });
  })) editPot(null);
};
$('add').onclick = () => openEntry();
$('batch').onclick = () => openEntry(null, new Map(selected));
$('today').onclick = () => navigate(today());
$('previous').onclick = () => navigate(shift(week, -7));
$('next').onclick = () => navigate(shift(week, 7));
$('jump').onchange = event => navigate(event.target.value);
for (const dialog of [entryDialog, syncDialog]) {
  dialog.querySelector('[data-close]').onclick = () => { if (!busy) dialog.close(); };
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
}
function hideCode() { $('sync-code').type = 'password'; $('show-code').textContent = 'Показать код'; }
$('sync-open').onclick = () => { message('sync-feedback'); hideCode(); syncDialog.showModal(); };
$('show-code').onclick = () => {
  if ($('sync-code').type === 'text') hideCode();
  else { $('sync-code').type = 'text'; $('show-code').textContent = 'Скрыть код'; }
};
$('copy-code').onclick = async () => {
  try { await navigator.clipboard.writeText(session.code); message('sync-feedback', 'Код скопирован.'); }
  catch { $('sync-code').focus(); $('sync-code').select(); message('sync-feedback', 'Скопируй выделенный код.'); }
};
$('join').onsubmit = async event => {
  event.preventDefault();
  const code = $('join').elements.code.value.trim().toLowerCase();
  if (!codePattern.test(code)) { message('sync-feedback', 'Код должен содержать 48 шестнадцатеричных символов.'); return; }
  if (await operation('sync-feedback', async () => saveCloud(code, await request(code)))) { $('join').reset(); message('sync-feedback', 'Устройство подключено.'); }
};
$('create-code').onclick = async () => {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
  if (await operation('sync-feedback', async () => saveCloud(code, await request(code, { action: 'create', ...local })))) message('sync-feedback', 'Бюджет создан. Сохрани код для других устройств.');
};
async function refresh(manual = false) {
  if (!session || busy) return;
  const baseline = session;
  if (manual) message('sync-feedback', 'Проверяю записи…');
  try {
    const updated = await request(baseline.code);
    if (busy || baseline !== session) return;
    saveCloud(baseline.code, updated);
    render();
    if (manual) message('sync-feedback', 'Записи актуальны.');
  } catch (error) { if (manual) message('sync-feedback', error.message); }
}
$('refresh').onclick = () => refresh(true);
$('disconnect').onclick = () => operation('sync-feedback', async () => {
  saveLocal({ entries: merge(session.entries, local.entries), subscriptions: merge(session.subscriptions, local.subscriptions) });
  localStorage.removeItem(cloudKey);
  session = null;
  hideCode();
  message('sync-feedback', 'Записи сохранены на этом устройстве.');
});
$('export').onclick = () => {
  const { entries, subscriptions } = data();
  const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, entries, subscriptions }, null, 2)], { type: 'application/json' }));
  const link = element('a');
  link.href = url;
  link.download = 'soprano-' + today() + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
for (const [id, input, parse] of [
  ['import', 'backup-file', async file => validate(JSON.parse((await file.text()).replace(/^\uFEFF/, '')))],
  ['import-bank', 'bank-file', async file => ({ entries: await parseBank(await file.arrayBuffer()), subscriptions: [] })]
]) {
  $(id).onclick = () => $(input).click();
  $(input).onchange = async () => {
    const file = $(input).files[0];
    $(input).value = '';
    if (file && await operation('sync-feedback', async () => restore(await parse(file)))) message('sync-feedback', 'Импорт завершён. Записи с теми же идентификаторами сохранены без изменений.');
  };
}
window.addEventListener('storage', event => {
  if (!busy && [null, localKey, cloudKey].includes(event.key)) { load(); render(); }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden) refresh(); }, 20000);
load();
render();
refresh();
