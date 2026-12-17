"""Недельный план доходов и расходов для оконного калькулятора."""

import re
import sqlite3
import tkinter as tk
from calendar import monthrange
from contextlib import closing
from datetime import date, datetime, timedelta
from pathlib import Path
from tkinter import messagebox, simpledialog, ttk


DATABASE = Path(__file__).with_name("budget.sqlite3")
MONTHS = ("Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль",
          "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь")
DATE_FORMAT = "%d.%m.%Y"


def parse_amount(value):
    value = re.sub(r"[ \u00a0\u202f]", "", value.strip()).replace("−", "-")
    match = re.fullmatch(r"(-?)([0-9]{1,16})(?:[,.]([0-9]{1,2}))?", value)
    if not match:
        raise ValueError("Укажите сумму, например 125,50.")
    sign, whole, fraction = match.groups()
    cents = int(whole) * 100 + int((fraction or "").ljust(2, "0"))
    return -cents if sign else cents


def format_amount(cents):
    whole, fraction = divmod(abs(cents), 100)
    sign = "−" if cents < 0 else ""
    return f"{sign}{whole:,}".replace(",", " ") + f",{fraction:02d}"


def monthly_dates(first, month):
    """Даты списаний от первого платежа до конца выбранного месяца."""
    for index in range(first.year * 12 + first.month - 1, month.year * 12 + month.month):
        year, zero_based_month = divmod(index, 12)
        number = zero_based_month + 1
        yield date(year, number, min(first.day, monthrange(year, number)[1]))


def weekly_totals(month, opening, records):
    """Строки месяца с переносом остатка из предыдущих операций."""
    last = month.replace(day=monthrange(month.year, month.month)[1])
    balance = opening + sum(amount for day, _, amount in records if day < month)
    first = month
    while True:
        end = first.replace(day=min(first.day + 6 - first.weekday(), last.day))
        amounts = [amount for day, _, amount in records if first <= day <= end]
        income = sum(amount for amount in amounts if amount > 0)
        expenses = -sum(amount for amount in amounts if amount < 0)
        closing_balance = balance + income - expenses
        yield first, end, balance, income, expenses, closing_balance
        if end == last:
            break
        balance = closing_balance
        first = end + timedelta(days=1)


class TransactionDialog(simpledialog.Dialog):
    def __init__(self, parent, day, description="", amount=0, *, subscription=False):
        self.subscription = subscription
        self.day = tk.StringVar(parent, day.strftime(DATE_FORMAT))
        self.description = tk.StringVar(parent, description)
        self.amount = tk.StringVar(parent, format_amount(abs(amount)) if amount else "")
        self.kind = tk.StringVar(parent, "Доход" if amount > 0 else "Расход")
        self.error = tk.StringVar(parent)
        title = "Добавить подписку" if subscription else (
            "Изменить запись" if amount else "Добавить запись"
        )
        super().__init__(parent, title)

    def body(self, frame):
        if not self.subscription:
            ttk.Label(frame, text="Вид записи").grid(row=0, column=0, sticky="w", pady=5)
            ttk.Combobox(frame, textvariable=self.kind, state="readonly",
                         values=("Расход", "Доход"), width=27).grid(row=0, column=1, sticky="ew")
        for row, label, variable in (
            (1, "Первое списание (ДД.ММ.ГГГГ)" if self.subscription else "Дата (ДД.ММ.ГГГГ)", self.day),
            (2, "Сумма", self.amount),
            (3, "Название" if self.subscription else "Описание", self.description),
        ):
            ttk.Label(frame, text=label).grid(row=row, column=0, sticky="w", padx=(0, 12), pady=5)
            entry = ttk.Entry(frame, textvariable=variable, width=30)
            entry.grid(row=row, column=1, sticky="ew")
            if variable is self.amount:
                amount_entry = entry
        ttk.Label(frame, textvariable=self.error, foreground="#a62626", wraplength=310).grid(
            row=4, column=0, columnspan=2, sticky="w", pady=(6, 0))
        return amount_entry

    def buttonbox(self):
        box = ttk.Frame(self, padding=(12, 0, 12, 12))
        box.pack(fill="x")
        ttk.Button(box, text="Отмена", command=self.cancel).pack(side="right")
        ttk.Button(box, text="Сохранить", command=self.ok).pack(side="right", padx=(0, 8))
        self.bind("<Return>", self.ok)
        self.bind("<Escape>", self.cancel)

    def validate(self):
        try:
            day = datetime.strptime(self.day.get().strip(), DATE_FORMAT).date()
        except ValueError:
            self.error.set("Укажите дату в формате ДД.ММ.ГГГГ.")
            return False
        try:
            amount = parse_amount(self.amount.get())
            if amount <= 0:
                raise ValueError("Введите сумму больше нуля.")
        except ValueError as error:
            self.error.set(str(error))
            return False
        description = self.description.get().strip()
        if self.subscription and not description:
            self.error.set("Введите название подписки.")
            return False
        if self.kind.get() == "Расход":
            amount = -amount
        self.result = (day, description, amount)
        return True


class BudgetPlanner(tk.Toplevel):
    def __init__(self, parent, database=DATABASE):
        self.database = database
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("""
                CREATE TABLE IF NOT EXISTS budget (
                    id INTEGER PRIMARY KEY CHECK (id = 1), opening INTEGER NOT NULL
                )
            """)
            connection.execute("INSERT OR IGNORE INTO budget VALUES (1, 0)")
            connection.execute("""
                CREATE TABLE IF NOT EXISTS transactions (
                    id INTEGER PRIMARY KEY,
                    day TEXT NOT NULL,
                    description TEXT NOT NULL,
                    amount INTEGER NOT NULL CHECK (amount != 0)
                )
            """)
            connection.execute("""
                CREATE TABLE IF NOT EXISTS subscriptions (
                    id INTEGER PRIMARY KEY,
                    first_day TEXT NOT NULL,
                    name TEXT NOT NULL,
                    amount INTEGER NOT NULL CHECK (amount < 0)
                )
            """)
        super().__init__(parent)
        self.title("План бюджета")
        self.geometry("800x730")
        self.minsize(680, 650)
        self.configure(background="#edf1f7")
        self.month = date.today().replace(day=1)
        self.build_widgets()
        try:
            self.refresh(date.today())
        except sqlite3.Error:
            self.destroy()
            raise

    def build_widgets(self):
        style = ttk.Style(self)
        style.configure("Budget.Treeview", font=("Segoe UI", 10), rowheight=27)
        style.configure("Budget.Treeview.Heading", font=("Segoe UI Semibold", 10))
        style.configure("Budget.TFrame", background="#edf1f7")
        style.configure("Budget.TLabel", background="#edf1f7", foreground="#17243d",
                        font=("Segoe UI", 10))
        style.configure("Title.Budget.TLabel", font=("Segoe UI Semibold", 16))
        style.configure("Section.Budget.TLabel", font=("Segoe UI Semibold", 11))
        area = ttk.Frame(self, padding=16, style="Budget.TFrame")
        area.pack(fill="both", expand=True)

        toolbar = ttk.Frame(area, style="Budget.TFrame")
        toolbar.pack(fill="x", pady=(0, 12))
        self.previous = ttk.Button(toolbar, text="‹", width=3, command=lambda: self.move_month(-1))
        self.previous.pack(side="left")
        self.month_label = ttk.Label(toolbar, width=17, anchor="center", style="Title.Budget.TLabel")
        self.month_label.pack(side="left", padx=4)
        self.following = ttk.Button(toolbar, text="›", width=3, command=lambda: self.move_month(1))
        self.following.pack(side="left")
        ttk.Button(toolbar, text="Сегодня", command=lambda: self.show_day(date.today())).pack(
            side="left", padx=(8, 0))
        self.opening_button = ttk.Button(toolbar, command=self.change_opening)
        self.opening_button.pack(side="right")

        self.weeks = ttk.Treeview(area, show="headings", selectmode="browse", height=6,
                                  columns=("week", "opening", "income", "expenses", "closing"),
                                  style="Budget.Treeview")
        for column, heading, width in (
            ("week", "Неделя", 170), ("opening", "На начало", 120),
            ("income", "Доходы", 105), ("expenses", "Расходы", 105),
            ("closing", "На конец", 145),
        ):
            anchor = "w" if column == "week" else "e"
            self.weeks.heading(column, text=heading, anchor=anchor)
            self.weeks.column(column, width=width, minwidth=80, anchor=anchor)
        self.weeks.tag_configure("negative", foreground="#a62626")
        self.weeks.pack(fill="x")
        self.weeks.bind("<<TreeviewSelect>>", self.show_week)
        self.month_summary = ttk.Label(area, style="Section.Budget.TLabel")
        self.month_summary.pack(fill="x", pady=(9, 15))

        actions = ttk.Frame(area, style="Budget.TFrame")
        actions.pack(fill="x", pady=(0, 7))
        self.week_label = ttk.Label(actions, style="Section.Budget.TLabel")
        self.week_label.pack(side="left")
        self.delete_button = ttk.Button(actions, text="Удалить", command=self.delete_transaction)
        self.delete_button.pack(side="right")
        self.edit_button = ttk.Button(actions, text="Изменить", command=self.edit_transaction)
        self.edit_button.pack(side="right", padx=6)
        ttk.Button(actions, text="Добавить запись", command=self.add_transaction).pack(side="right")

        ledger = ttk.Frame(area, style="Budget.TFrame")
        ledger.pack(fill="both", expand=True)
        self.transactions = ttk.Treeview(ledger, show="headings", selectmode="browse", height=4,
                                         columns=("day", "description", "amount"),
                                         style="Budget.Treeview")
        for column, heading, width, anchor in (
            ("day", "Дата", 110, "w"), ("description", "Описание", 385, "w"),
            ("amount", "Сумма", 145, "e"),
        ):
            self.transactions.heading(column, text=heading, anchor=anchor)
            self.transactions.column(column, width=width, minwidth=85, anchor=anchor,
                                     stretch=column == "description")
        scrollbar = ttk.Scrollbar(ledger, orient="vertical", command=self.transactions.yview)
        self.transactions.configure(yscrollcommand=scrollbar.set)
        scrollbar.pack(side="right", fill="y")
        self.transactions.pack(side="left", fill="both", expand=True)
        self.transactions.bind("<<TreeviewSelect>>", self.update_actions)
        self.transactions.bind("<Double-Button-1>", self.on_transaction_double_click)

        subscriptions_header = ttk.Frame(area, style="Budget.TFrame")
        subscriptions_header.pack(fill="x", pady=(14, 7))
        ttk.Label(subscriptions_header, text="Подписки", style="Section.Budget.TLabel").pack(side="left")
        ttk.Button(subscriptions_header, text="Добавить подписку", command=self.add_subscription).pack(
            side="right")

        subscriptions_list = ttk.Frame(area, style="Budget.TFrame")
        subscriptions_list.pack(fill="x")
        self.subscriptions = ttk.Treeview(subscriptions_list, show="headings", height=3,
                                          columns=("name", "first_day", "day", "amount"),
                                          style="Budget.Treeview")
        for column, heading, width, anchor in (
            ("name", "Название", 245, "w"), ("first_day", "Первое списание", 135, "w"),
            ("day", "Число месяца", 120, "w"), ("amount", "Сумма в месяц", 135, "e"),
        ):
            self.subscriptions.heading(column, text=heading, anchor=anchor)
            self.subscriptions.column(column, width=width, minwidth=100, anchor=anchor,
                                      stretch=column == "name")
        scrollbar = ttk.Scrollbar(subscriptions_list, orient="vertical", command=self.subscriptions.yview)
        self.subscriptions.configure(yscrollcommand=scrollbar.set)
        scrollbar.pack(side="right", fill="y")
        self.subscriptions.pack(side="left", fill="x", expand=True)

    def refresh(self, focus_day, selected_id=None):
        with closing(sqlite3.connect(self.database)) as connection:
            connection.execute("BEGIN")
            self.opening = connection.execute("SELECT opening FROM budget WHERE id = 1").fetchone()[0]
            records = connection.execute("""
                SELECT id, day, description, amount FROM transactions ORDER BY day, id
            """).fetchall()
            subscriptions = connection.execute("""
                SELECT id, first_day, name, amount FROM subscriptions ORDER BY name, id
            """).fetchall()
        self.records = {identifier: (date.fromisoformat(day), description, amount)
                        for identifier, day, description, amount in records}
        self.subscriptions.delete(*self.subscriptions.get_children())
        for identifier, first_day, name, amount in subscriptions:
            first = date.fromisoformat(first_day)
            self.subscriptions.insert("", "end", values=(
                name, first.strftime(DATE_FORMAT), first.day, format_amount(-amount),
            ))
            for day in monthly_dates(first, self.month):
                self.records[f"subscription-{identifier}-{day}"] = (day, f"{name} · подписка", amount)
        self.records = dict(sorted(self.records.items(), key=lambda item: item[1][0]))
        weeks = list(weekly_totals(self.month, self.opening, self.records.values()))
        self.month_label.configure(text=f"{MONTHS[self.month.month - 1]} {self.month.year}")
        self.previous.configure(state="disabled" if self.month == date.min else "normal")
        self.following.configure(state="disabled" if self.month == date(9999, 12, 1) else "normal")
        self.opening_button.configure(text=f"Стартовый остаток  {format_amount(self.opening)}")
        self.weeks.delete(*self.weeks.get_children())
        self.week_ranges = {}
        for start, end, opening, income, expenses, balance in weeks:
            key = start.isoformat()
            self.week_ranges[key] = (start, end)
            self.weeks.insert("", "end", iid=key, tags=("negative",) if balance < 0 else (), values=(
                f"{start:%d.%m} – {end:%d.%m}", format_amount(opening), format_amount(income),
                format_amount(expenses), format_amount(balance),
            ))
            if start <= focus_day <= end:
                self.weeks.selection_set(key)
                self.weeks.focus(key)
        self.month_summary.configure(text=(
            f"За месяц    Доходы {format_amount(sum(week[3] for week in weeks))}"
            f"     Расходы {format_amount(sum(week[4] for week in weeks))}"
            f"     Остаток {format_amount(weeks[-1][-1])}"
        ))
        self.show_week()
        if selected_id is not None and self.transactions.exists(str(selected_id)):
            self.transactions.selection_set(str(selected_id))
            self.transactions.see(str(selected_id))

    def show_week(self, event=None):
        selection = self.weeks.selection()
        if not selection or selection[0] == getattr(self, "shown_week", None):
            return
        self.shown_week = selection[0]
        start, end = self.week_ranges[self.shown_week]
        self.transactions.delete(*self.transactions.get_children())
        for identifier, (day, description, amount) in self.records.items():
            if start <= day <= end:
                self.transactions.insert("", "end", iid=str(identifier), values=(
                    day.strftime(DATE_FORMAT), description or ("Доход" if amount > 0 else "Расход"),
                    ("+" if amount > 0 else "") + format_amount(amount),
                ))
        label = f"Записи за {start:%d.%m} – {end:%d.%m}"
        if not self.transactions.get_children():
            label = f"{start:%d.%m} – {end:%d.%m} · пока нет записей"
        self.week_label.configure(text=label)
        self.update_actions()

    def update_actions(self, event=None):
        selection = self.transactions.selection()
        state = "normal" if selection and selection[0].isdigit() else "disabled"
        self.edit_button.configure(state=state)
        self.delete_button.configure(state=state)

    def on_transaction_double_click(self, event):
        if self.transactions.identify_row(event.y):
            self.edit_transaction()

    def show_day(self, day, selected_id=None):
        self.month = day.replace(day=1)
        self.shown_week = None
        self.refresh(day, selected_id)

    def move_month(self, direction):
        year, month = divmod(self.month.year * 12 + self.month.month - 1 + direction, 12)
        destination = date(year, month + 1, 1)
        today = date.today()
        self.show_day(today if destination == today.replace(day=1) else destination)

    def selected_week_day(self):
        start, end = self.week_ranges[self.weeks.selection()[0]]
        today = date.today()
        return today if start <= today <= end else start

    def save(self, statement, values, day, selected_id=None):
        try:
            with closing(sqlite3.connect(self.database)) as connection, connection:
                connection.execute(statement, values)
        except sqlite3.Error as error:
            messagebox.showerror("План бюджета", f"Не удалось сохранить изменения.\n{error}",
                                 parent=self)
            return
        self.show_day(day, selected_id)

    def change_opening(self):
        value = simpledialog.askstring("Стартовый остаток", "Сколько денег было до первой записи?",
                                       initialvalue=format_amount(self.opening), parent=self)
        if value is None:
            return
        try:
            amount = parse_amount(value)
        except ValueError as error:
            messagebox.showerror("Стартовый остаток", str(error), parent=self)
            return
        self.save("UPDATE budget SET opening = ? WHERE id = 1", (amount,), self.selected_week_day())

    def add_transaction(self):
        dialog = TransactionDialog(self, self.selected_week_day())
        if dialog.result:
            day, description, amount = dialog.result
            self.save("INSERT INTO transactions (day, description, amount) VALUES (?, ?, ?)",
                      (day.isoformat(), description, amount), day)

    def add_subscription(self):
        dialog = TransactionDialog(self, self.selected_week_day(), subscription=True)
        if dialog.result:
            day, name, amount = dialog.result
            self.save("INSERT INTO subscriptions (first_day, name, amount) VALUES (?, ?, ?)",
                      (day.isoformat(), name, amount), day)

    def edit_transaction(self):
        selection = self.transactions.selection()
        if not selection or not selection[0].isdigit():
            return
        identifier = int(selection[0])
        dialog = TransactionDialog(self, *self.records[identifier])
        if dialog.result:
            day, description, amount = dialog.result
            self.save("UPDATE transactions SET day = ?, description = ?, amount = ? WHERE id = ?",
                      (day.isoformat(), description, amount, identifier), day, identifier)

    def delete_transaction(self):
        selection = self.transactions.selection()
        if not selection or not selection[0].isdigit():
            return
        identifier = int(selection[0])
        day, description, amount = self.records[identifier]
        if messagebox.askyesno("Удалить запись?", f"{description or 'Запись'} · {format_amount(amount)}",
                               parent=self):
            self.save("DELETE FROM transactions WHERE id = ?", (identifier,), day)
