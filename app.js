"use strict";

const earliestDate = "1900-01-01";
const latestDate = "9998-12-31";
const storageKey = "snezhny-byudzhet.entries.v1";
const dateFormatter = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", timeZone: "UTC" });
const amountFormatter = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "PLN", currencyDisplay: "narrowSymbol" });
const todayFormatter = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" });

const byId = (id) => document.getElementById(id);
const form = byId("entry-form");
const dialog = byId("entry-dialog");
const entryFields = form.elements;
const weekTabs = byId("week-tabs");
let selectedWeek = monday(todayFormatter.format(new Date()));
let entries = [];
let editingId = null;

function asDate(key) {
  return new Date(key + "T12:00:00Z");
}

function addDays(key, days) {
  const date = asDate(key);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function monday(key) {
  return addDays(key, -((asDate(key).getUTCDay() + 6) % 7));
}

function validDate(key) {
  if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key) || key < earliestDate || key > latestDate) return false;
  const date = asDate(key);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === key;
}

function dateLabel(key) {
  return dateFormatter.format(asDate(key)).replace(/\.$/, "");
}

function readEntries() {
  const raw = localStorage.getItem(storageKey);
  if (raw === null) return [];
  const stored = JSON.parse(raw);
  if (!Array.isArray(stored) || !stored.every((entry) => entry &&
    typeof entry.id === "string" && typeof entry.description === "string" &&
    (entry.type === "income" || entry.type === "expense") && validDate(entry.date) &&
    Number.isSafeInteger(entry.cents) && entry.cents > 0) ||
    new Set(stored.map((entry) => entry.id)).size !== stored.length) {
    throw new Error("Invalid saved records");
  }
  return stored;
}

function setStorageStatus(ok) {
  byId("storage-status").textContent = ok ? "Сохранение на устройстве" : "Хранилище недоступно";
  document.querySelector(".storage").classList.toggle("problem", !ok);
}

function refreshEntries() {
  try {
    entries = readEntries();
    setStorageStatus(true);
  } catch {
    setStorageStatus(false);
  }
  render();
}

function saveChange(change) {
  try {
    const updated = change(readEntries());
    localStorage.setItem(storageKey, JSON.stringify(updated));
    entries = updated;
    setStorageStatus(true);
    return true;
  } catch {
    setStorageStatus(false);
    showError("Запись не сохранилась. Проверь, разрешено ли этому сайту сохранять данные.");
    return false;
  }
}

function weekLabel(start, end) {
  return start.slice(0, 7) === end.slice(0, 7)
    ? Number(start.slice(-2)) + "–" + dateLabel(end)
    : dateLabel(start) + " – " + dateLabel(end);
}

function weekNote(start, end, todayWeek) {
  if (start.slice(0, 4) !== end.slice(0, 4) || start.endsWith("-01-01")) return "Новый год";
  if (start === todayWeek) return "Эта неделя";
  return start.slice(0, 4);
}

function textElement(tag, className, value) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = value;
  return element;
}

function navigate(key) {
  if (!validDate(key)) return;
  selectedWeek = monday(key);
  render();
}

function renderWeeks(end) {
  const todayWeek = monday(todayFormatter.format(new Date()));
  const startYear = Number(selectedWeek.slice(0, 4));
  const endYear = Number(end.slice(0, 4));
  const seasonYear = Number(end.slice(5, 7)) < 7 ? endYear - 1 : endYear;
  byId("season").textContent = "ЗИМА " + seasonYear + " / " + (seasonYear + 1);
  byId("week-title").textContent = startYear === endYear
    ? weekLabel(selectedWeek, end) + " " + endYear
    : dateLabel(selectedWeek) + " " + startYear + " – " + dateLabel(end) + " " + endYear;
  byId("jump-date").value = selectedWeek;
  byId("previous-week").disabled = addDays(selectedWeek, -1) < earliestDate;
  byId("next-week").disabled = end >= latestDate;

  const buttons = [];
  for (let offset = -2; offset <= 2; offset++) {
    const start = addDays(selectedWeek, offset * 7);
    if (!validDate(start)) continue;
    const finish = addDays(start, 6);
    const button = textElement("button", "week-tab", "");
    button.type = "button";
    button.classList.toggle("outer-week", Math.abs(offset) === 2);
    button.append(textElement("span", "", weekLabel(start, finish)), textElement("small", "", weekNote(start, finish, todayWeek)));
    button.setAttribute("aria-pressed", String(offset === 0));
    button.dataset.week = start;
    buttons.push(button);
  }
  weekTabs.replaceChildren(...buttons);
}

function createEntryRow(entry) {
  const row = document.createElement("li");
  const button = textElement("button", "entry-row", "");
  button.type = "button";
  button.dataset.entry = entry.id;
  const symbol = entry.type === "income" ? "+" : "−";
  const icon = textElement("span", "entry-icon " + entry.type, symbol);
  icon.setAttribute("aria-hidden", "true");
  const info = document.createElement("span");
  info.append(textElement("span", "entry-name", entry.description), textElement("span", "entry-date", dateLabel(entry.date)));
  button.append(icon, info, textElement("span", "amount " + entry.type, symbol + amountFormatter.format(entry.cents / 100)));
  row.append(button);
  return row;
}

function render() {
  const end = addDays(selectedWeek, 6);
  renderWeeks(end);
  const items = entries.filter((entry) => entry.date >= selectedWeek && entry.date <= end)
    .reverse().sort((first, second) => second.date.localeCompare(first.date));
  const totals = { income: 0, expense: 0 };
  for (const entry of items) totals[entry.type] += entry.cents;
  const balance = totals.income - totals.expense;
  byId("income-total").textContent = amountFormatter.format(totals.income / 100);
  byId("expense-total").textContent = amountFormatter.format(totals.expense / 100);
  byId("balance-total").textContent = amountFormatter.format(balance / 100);
  byId("balance-total").classList.toggle("negative", balance < 0);
  byId("entry-count").textContent = String(items.length);
  byId("empty").hidden = items.length > 0;
  byId("entries").replaceChildren(...items.map(createEntryRow));
}

function showError(message) {
  const error = byId("form-error");
  error.textContent = message;
  error.hidden = !message;
}

function openEntry(entry) {
  form.reset();
  showError("");
  editingId = entry?.id ?? null;
  byId("dialog-title").textContent = entry ? "Изменить запись" : "Новая запись";
  byId("delete-entry").hidden = !entry;
  const today = todayFormatter.format(new Date());
  entryFields.type.value = entry?.type ?? "income";
  entryFields.description.value = entry?.description ?? "";
  entryFields.amount.value = entry ? (entry.cents / 100).toFixed(2).replace(".", ",") : "";
  entryFields.date.value = entry?.date ?? (selectedWeek === monday(today) ? today : selectedWeek);
  dialog.showModal();
  entryFields.description.focus();
}

function parseAmount(value) {
  const match = /^(\d{1,9})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  if (!match) return 0;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const description = entryFields.description.value.trim();
  const cents = parseAmount(entryFields.amount.value);
  const date = entryFields.date.value;
  if (!description) return showError("Добавь описание записи.");
  if (!cents) return showError("Введи сумму больше нуля с точностью до двух знаков, например 12,50.");
  if (!validDate(date)) return showError("Выбери дату записи.");

  const entry = { id: editingId ?? crypto.randomUUID(), description, cents, date, type: entryFields.type.value };
  if (!saveChange((current) => current.some((item) => item.id === entry.id)
    ? current.map((item) => item.id === entry.id ? entry : item)
    : [...current, entry])) return;

  dialog.close();
  navigate(date);
  byId("announcement").textContent = "Запись сохранена.";
});

byId("delete-entry").addEventListener("click", () => {
  if (!editingId || !window.confirm("Удалить эту запись?")) return;
  if (!saveChange((current) => current.filter((entry) => entry.id !== editingId))) return;
  dialog.close();
  render();
  byId("add-entry").focus();
  byId("announcement").textContent = "Запись удалена.";
});

byId("add-entry").addEventListener("click", () => openEntry());
byId("close-dialog").addEventListener("click", () => dialog.close());
byId("previous-week").addEventListener("click", () => navigate(addDays(selectedWeek, -7)));
byId("next-week").addEventListener("click", () => navigate(addDays(selectedWeek, 7)));
byId("current-week").addEventListener("click", () => navigate(todayFormatter.format(new Date())));
byId("jump-date").addEventListener("change", (event) => navigate(event.target.value));
weekTabs.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-week]");
  if (!button) return;
  navigate(button.dataset.week);
  weekTabs.querySelector('[aria-pressed="true"]')?.focus();
});
byId("entries").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-entry]");
  if (!button) return;
  const entry = entries.find((item) => item.id === button.dataset.entry);
  if (entry) openEntry(entry);
});
window.addEventListener("storage", (event) => {
  if (event.key === storageKey || event.key === null) refreshEntries();
});

refreshEntries();
