"""Оконный калькулятор. Для запуска в Windows выполните py calculator.py."""

import re
import tkinter as tk
from decimal import Decimal
from sqlite3 import Error as DatabaseError
from tkinter import font, messagebox

from budget import BudgetPlanner


SYMBOLS = str.maketrans({"*": "×", "/": "÷", "-": "−", ".": ","})
KEYS = (
    ("C", "(", ")", "⌫"),
    ("7", "8", "9", "÷"),
    ("4", "5", "6", "×"),
    ("1", "2", "3", "−"),
    ("0", ",", "=", "+"),
)


def calculate(expression):
    """Разбирает только числа, скобки и четыре арифметические операции."""
    expression = expression.translate(SYMBOLS).replace(",", ".")
    tokens = re.findall(r"[0-9]+(?:\.[0-9]*)?|\.[0-9]+|\S", expression)
    tokens.reverse()

    def factor():
        if not tokens:
            raise ValueError
        token = tokens.pop()
        if token == "(":
            result = addition()
            if not tokens or tokens.pop() != ")":
                raise ValueError
            return result
        if token in ("−", "+"):
            return -factor() if token == "−" else factor()
        if token[0].isdecimal() or (token.startswith(".") and len(token) > 1):
            return Decimal(token)
        raise ValueError

    def multiplication():
        result = factor()
        while tokens and tokens[-1] in ("×", "÷"):
            operator = tokens.pop()
            number = factor()
            if operator == "÷" and number == 0:
                raise ZeroDivisionError
            result = result * number if operator == "×" else result / number
        return result

    def addition():
        result = multiplication()
        while tokens and tokens[-1] in ("+", "−"):
            operator = tokens.pop()
            number = multiplication()
            result = result + number if operator == "+" else result - number
        return result

    value = addition()
    if tokens:
        raise ValueError
    return value


class Calculator:
    def __init__(self, root):
        self.root = root
        self.planner = None
        self.expression = ""
        self.finished = False
        root.title("Калькулятор")
        root.configure(bg="#edf1f7", padx=12, pady=12)
        root.minsize(320, 420)
        root.geometry("360x480")

        tk.Button(root, text="План бюджета", command=self.open_planner,
                  font=("Segoe UI Semibold", 11), bg="#dce6ff", fg="#234cad",
                  relief="flat", cursor="hand2", padx=12, pady=5).pack(anchor="w", padx=4)

        self.history = tk.Label(root, text="", anchor="e", bg="#edf1f7",
                                fg="#586780", font=("Segoe UI", 13))
        self.history.pack(fill="x", padx=8, pady=(8, 0))
        self.fonts = [font.Font(family="Segoe UI Semibold", size=size)
                      for size in (30, 24, 20, 16, 13, 11)]
        panel = tk.Frame(root, bg="#edf1f7", height=self.fonts[0].metrics("linespace") + 6)
        panel.pack(fill="x", padx=6, pady=(2, 18))
        self.display = tk.StringVar(value="0")
        self.screen = tk.Entry(panel, textvariable=self.display, state="readonly",
                               readonlybackground="#edf1f7", fg="#17243d",
                               relief="flat", justify="right", width=1,
                               font=self.fonts[0])
        self.screen.place(relwidth=1, rely=0.5, anchor="w")
        panel.bind("<Configure>", lambda event: self.refresh(event.width))

        pad = tk.Frame(root, bg="#edf1f7")
        pad.pack(fill="both", expand=True)
        for column in range(4):
            pad.columnconfigure(column, weight=1, uniform="columns")
        for row, keys in enumerate(KEYS):
            pad.rowconfigure(row, weight=1, uniform="rows")
            for column, key in enumerate(keys):
                bg, fg = "#ffffff", "#17243d"
                if key == "=":
                    bg, fg = "#2956cb", "#ffffff"
                elif key == "C":
                    bg, fg = "#ffe1df", "#af2929"
                elif key in "+−×÷()⌫":
                    bg, fg = "#dce6ff", "#234cad"
                button = tk.Button(
                    pad, text=key, command=lambda k=key: self.press(k),
                    font=("Segoe UI Symbol" if key == "⌫" else "Segoe UI", 18),
                    bg=bg, fg=fg, activebackground="#becff5", activeforeground="#17243d",
                    relief="flat", borderwidth=0, cursor="hand2", takefocus=False,
                )
                button.grid(row=row, column=column, sticky="nsew", padx=4, pady=4)
        root.bind("<KeyPress>", self.on_key)
        self.screen.focus_set()

    def open_planner(self):
        if self.planner is not None and self.planner.winfo_exists():
            self.planner.deiconify()
            self.planner.lift()
            return
        try:
            self.planner = BudgetPlanner(self.root)
        except DatabaseError as error:
            messagebox.showerror("План бюджета", f"Не удалось открыть бюджет.\n{error}",
                                 parent=self.root)

    def refresh(self, width):
        text = self.expression or "0"
        size = next((f for f in self.fonts if f.measure(text) <= width - 8), self.fonts[-1])
        self.screen.configure(font=size)
        self.display.set(text)
        self.screen.xview_moveto(1)

    def on_key(self, event):
        special = {"Return": "=", "KP_Enter": "=", "BackSpace": "⌫",
                   "Escape": "C", "Delete": "C"}
        key = special.get(event.keysym, event.char.translate(SYMBOLS))
        if key and key in "0123456789,+−×÷()=⌫Cc":
            self.press(key.upper())
            return "break"

    def press(self, key):
        if key == "=":
            if not self.expression or self.finished:
                return
            try:
                value = calculate(self.expression)
            except ZeroDivisionError:
                self.history.config(text="На ноль делить нельзя", fg="#af2929")
                return
            except ValueError:
                self.history.config(text="Проверьте выражение", fg="#af2929")
                return
            self.history.config(text=self.expression + " =", fg="#586780")
            self.expression = format(value.normalize(), "f").translate(SYMBOLS) if value else "0"
            self.finished = True
        else:
            self.history.config(text="")
            if key == "C" or (self.finished and key in "0123456789,("):
                self.expression = ""
            self.finished = False
            if key == "⌫":
                self.expression = self.expression[:-1]
            elif key != "C" and len(self.expression) < 150:
                last = self.expression[-1:]
                if key == ",":
                    if "," in re.split(r"[+−×÷()]", self.expression)[-1]:
                        return
                    if not last.isdigit():
                        key = "0,"
                if (key == "(" and (last.isdigit() or last == ")")) or (
                    last == ")" and key[0].isdigit()
                ):
                    self.expression += "×"
                self.expression += key
        self.refresh(self.screen.winfo_width())


if __name__ == "__main__":
    window = tk.Tk()
    Calculator(window)
    window.mainloop()
