"""Проверка отдельного режима с подставным сервером: Playwright и Chromium."""
import functools
import http.server
import json
import re
import os
import shutil
import threading
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def check(browser, base):
    origin = base.rstrip("/")
    wallets = {}
    entries = {"old": {"id": "old", "owner": "author", "scope": "personal", "kind": "expense",
                       "title": "Старая запись", "date": "2026-01-01", "amount": 100, "wallet_id": None}}
    calls, page_errors = [], []
    wallets_ready, linked_ready, discovery = True, True, "ready"

    def route(request):
        req = request.request
        if not req.url.startswith(base):
            return request.abort()
        endpoint = urlparse(req.url).path
        if not endpoint.startswith(("/auth/", "/rest/")):
            return request.continue_()
        payload = req.post_data_json if req.post_data else {}
        status = 200
        if endpoint == "/auth/v1/token":
            email = payload["email"]
            actor = email.split("@")[0]
            assert actor in ("author", "partner")
            result = {"access_token": actor, "refresh_token": "fixture", "expires_in": 3600,
                      "user": {"id": actor, "email": email, "email_confirmed_at": "2026-01-01T10:00:00Z"}}
        else:
            actor = req.headers["authorization"].removeprefix("Bearer ")
            name = endpoint.rsplit("/", 1)[1]
            calls.append((actor, name, payload))
            if name == "we_client_features":
                assert payload == {}
                if discovery == "missing":
                    status, result = 404, {"code":"PGRST202","message":"Function missing"}
                elif discovery == "offline":
                    return request.abort("timedout")
                else:
                    result = {"wallets": True}
            elif name == "we_pair_state":
                result = {"id": "pair", "members": 2}
            elif name == "we_entry_trash":
                result = []
            elif name == "we_entry_list":
                result = [e for e in entries.values() if e["owner"] == actor or e["scope"] == "shared"]
            elif (name.startswith("we_wallet_") and not wallets_ready) or (name == "we_entry_save_with_wallet" and not linked_ready):
                status, result = 404, {"code": "PGRST202", "message": "Function missing"}
            elif name == "we_category_list":
                status, result = 404, {"code":"PGRST202","message":"Function missing"}
            elif name == "we_wallet_list":
                result = [{**w, "balance": str(sum(e["amount"] * (1 if e["kind"] == "income" else -1)
                                                  for e in entries.values() if e["wallet_id"] == w["id"]))}
                          for w in wallets.values() if w["owner"] == actor or w["scope"] == "shared"]
            elif name == "we_wallet_save":
                ident = payload["p_id"]
                prev = wallets.get(ident)
                assert not prev or (prev["owner"] == actor and prev["scope"] == payload["p_scope"] and not prev["archived_at"])
                wallets[ident] = {"id": ident, "owner": actor, "scope": payload["p_scope"], "archived_at": None,
                                  "name": payload["p_name"], "kind": payload["p_kind"]}
                result = {"id": ident}
            elif name == "we_wallet_set_archived":
                w = wallets[payload["p_id"]]
                assert w["owner"] == actor
                w["archived_at"] = "2026-01-01T10:00:00Z" if payload["p_archived"] else None
                result = {"id": w["id"]}
            elif name in ("we_entry_save", "we_entry_save_with_wallet"):
                ident = payload["p_id"]
                prev = entries.get(ident)
                assert not prev or prev["owner"] == actor
                wallet_id = payload.get("p_wallet_id") if name == "we_entry_save_with_wallet" else (prev or {}).get("wallet_id")
                if wallet_id:
                    w = wallets[wallet_id]
                    assert w["scope"] == payload["p_scope"] and (w["owner"] == actor or w["scope"] == "shared")
                    assert not w["archived_at"] or (prev and prev["wallet_id"] == wallet_id)
                entries[ident] = {field: payload["p_" + field] for field in ("id", "scope", "kind", "date", "amount", "title")}
                entries[ident].update(owner=actor, wallet_id=wallet_id)
                result = {"id": ident}
            else:
                raise AssertionError("Unexpected RPC: " + name)
        request.fulfill(status=status, content_type="application/json", body=json.dumps(result))

    def signed_in(actor, width, theme):
        context = browser.new_context(viewport={"width": width, "height": 790}, is_mobile=True, has_touch=True,
                                      color_scheme=theme, service_workers="block")
        context.set_default_timeout(6000)
        context.route("**/*", route)
        page = context.new_page()
        page.on("pageerror", lambda error: page_errors.append(str(error)))
        page.on("dialog", lambda dialog: dialog.accept())
        page.goto(base + "?go=secureAccounts")
        page.get_by_label("URL проекта").fill(origin)
        page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
        page.get_by_role("button", name="Сохранить настройки").click()
        page.get_by_label("Электронная почта").fill(actor + "@example.test")
        page.get_by_label("Пароль").fill("synthetic-password")
        page.get_by_role("button", name="Войти по почте").click()
        expect(page.get_by_role("heading", name="Мы", exact=True)).to_be_focused()
        return context, page

    def button(page, name):
        return page.get_by_role("button", name=name, exact=True)

    def open_wallets(page):
        button(page, "Счета").click()
        expect(page.get_by_role("heading", name="Счета и кошельки")).to_be_focused()

    def create(page, title, scope, kind):
        button(page, "Добавить счёт").click()
        page.get_by_label("Название счёта").fill(title)
        page.get_by_label("Доступ").select_option(scope)
        page.get_by_label("Тип счёта").select_option(kind)
        button(page, "Сохранить счёт").click()
        expect(page.get_by_text(title, exact=True)).to_be_visible()
        return next(w["id"] for w in wallets.values() if w["name"] == title)

    def entry_form(page, title, amount, wallet_id=None):
        button(page, "Добавить операцию").click()
        page.get_by_label("Название", exact=True).fill(title)
        page.get_by_label("Сумма, ₽").fill(amount)
        if wallet_id:
            page.locator("select[name=wallet_id]").select_option(wallet_id)

    ca, author = signed_in("author", 320, "dark")
    cb, partner = signed_in("partner", 390, "light")
    open_wallets(author)
    private_id = create(author, "Личная карта", "personal", "card")
    shared_id = create(author, "Дом", "shared", "cash")
    open_wallets(partner)
    expect(partner.get_by_text("Дом", exact=True)).to_be_visible()
    expect(partner.get_by_text("Личная карта", exact=True)).to_have_count(0)
    expect(button(partner, "Изменить счёт: Дом")).to_have_count(0)
    expect(button(partner, "В архив: Дом")).to_have_count(0)
    for page, width in ((author, 320), (partner, 390)):
        assert page.evaluate("document.documentElement.scrollWidth") == width

    button(author, "Личные").click()
    expect(author.get_by_text("Старая запись", exact=True)).to_be_visible()
    entry_form(author, "Возврат", "17,30", private_id)
    author.locator("form[data-form=save] select[name=kind]").select_option("income")
    button(author, "Сохранить").press("Enter")
    expect(author.get_by_role("status").filter(has_text="Операция сохранена.")).to_be_focused()
    expect(author.get_by_text("Возврат", exact=True)).to_be_visible()
    expect(author.get_by_role("button", name=re.compile(r"^Изменить: Возврат · "))).to_be_visible()
    expect(author.get_by_role("button", name=re.compile(r"^Изменить: Старая запись · "))).to_be_visible()
    assert entries["old"]["wallet_id"] is None
    button(partner, "Общие").click()
    entry_form(partner, "Продукты", "135,50", shared_id)
    assert private_id not in partner.locator("select[name=wallet_id]").inner_html()
    button(partner, "Сохранить").click()
    expect(partner.get_by_text("Продукты", exact=True)).to_be_visible()

    open_wallets(author)
    expect(author.locator("article").filter(has_text="Дом")).to_contain_text("−135,50")
    expect(author.locator("article").filter(has_text="Личная карта")).to_contain_text("17,30")
    button(author, "Изменить счёт: Дом").click()
    author.get_by_label("Название счёта").fill("Общая карта")
    expect(author.get_by_label("Доступ")).to_have_count(0)
    button(author, "Сохранить счёт").click()
    expect(author.get_by_text("Общая карта", exact=True)).to_be_visible()
    button(author, "В архив: Общая карта").click()
    expect(author.get_by_role("heading", name="Архив счетов")).to_be_visible()
    expect(button(author, "Из архива: Общая карта")).to_be_visible()

    button(partner, "Добавить операцию").click()
    picker = partner.locator("select[name=wallet_id]")
    expect(picker.locator("option")).to_have_count(1)
    button(partner, "Отмена").press("Enter")
    expect(button(partner, "Добавить операцию")).to_be_focused()
    edit = partner.get_by_role("button", name=re.compile(r"^Изменить: Продукты · "))
    edit.press("Enter")
    expect(picker).to_have_value(shared_id)
    button(partner, "Отмена").press("Enter")
    expect(edit).to_be_focused()
    edit.press("Enter")
    expect(picker).to_have_value(shared_id)
    expect(picker.locator("option:checked")).to_contain_text("В архиве")
    button(partner, "Сохранить").click()
    expect(partner.get_by_text("Продукты", exact=True)).to_be_visible()
    assert next(e for e in entries.values() if e["title"] == "Продукты")["wallet_id"] == shared_id
    button(author, "Из архива: Общая карта").click()
    expect(button(author, "В архив: Общая карта")).to_be_visible()

    linked_ready = False
    button(author, "Личные").click()
    entry_form(author, "Не потерять привязку", "10", private_id)
    button(author, "Сохранить").click()
    expect(author.get_by_role("alert")).to_contain_text("SQL")
    assert not any(e["title"] == "Не потерять привязку" for e in entries.values())
    assert calls[-1][1] == "we_entry_save_with_wallet"
    button(author, "Отмена").click()

    wallets_ready = False
    discovery = "missing"
    cc, old = signed_in("author", 375, "light")
    old.locator(".sa-account-menu summary").click()
    expect(old.get_by_text("Пока недоступны: Счета", exact=False)).to_be_visible()
    old.locator(".sa-account-menu summary").click()
    button(old, "Операции").click()
    for title in ("Счета", "Категории", "Бюджеты"):
        expect(button(old, title)).to_be_disabled()
    expect(button(old, "Общие")).to_be_enabled()
    calls_before_old = len(calls)
    old.locator(".sa-account-menu summary").click()
    button(old, "Корзина").click()
    expect(old.get_by_text("Корзина пуста.")).to_be_visible()
    button(old, "Личные").click()
    entry_form(old, "Запись без обновления", "10")
    discovery = "offline"
    if not old.locator(".sa-account-menu").evaluate("el => el.open"):
        old.locator(".sa-account-menu summary").click()
    button(old, "Проверить дополнительные разделы").click()
    expect(old.get_by_text("Не удалось проверить дополнительные разделы.", exact=False)).to_be_visible()
    old.locator(".sa-account-menu summary").click()
    expect(old.get_by_label("Название", exact=True)).to_have_value("Запись без обновления")
    expect(old.get_by_label("Сумма, ₽")).to_have_value("10")
    expect(old.locator("select[name=wallet_id]")).to_have_count(0)
    button(old, "Сохранить").click()
    expect(old.get_by_text("Запись без обновления", exact=True)).to_be_visible()
    row = old.get_by_role("article").filter(has_text="Возврат")
    row.get_by_role("button", name="Изменить").click()
    expect(old.get_by_text("Текущая привязка сохранится.", exact=False)).to_be_visible()
    old.get_by_label("Название", exact=True).fill("Возврат уточнён")
    button(old, "Сохранить").click()
    expect(old.get_by_text("Возврат уточнён", exact=True)).to_be_visible()
    assert next(e for e in entries.values() if e["title"] == "Возврат уточнён")["wallet_id"] == private_id
    assert {name for _, name, _ in calls[calls_before_old:]} == {
        "we_client_features", "we_entry_trash", "we_pair_state", "we_entry_list", "we_entry_save"}
    discovery, wallets_ready, linked_ready = "ready", True, True
    if not old.locator(".sa-account-menu").evaluate("el => el.open"):
        old.locator(".sa-account-menu summary").click()
    button(old, "Проверить дополнительные разделы").click()
    old.locator(".sa-account-menu summary").click()
    open_wallets(old)
    expect(old.get_by_text("Личная карта", exact=True)).to_be_visible()
    expect(button(old, "Переводы между счетами")).to_have_count(0)
    cc.close()
    assert [payload["p_title"] for _, name, payload in calls if name == "we_entry_save"] == [
        "Запись без обновления", "Возврат уточнён"]
    assert not page_errors, page_errors
    ca.close()
    cb.close()


if __name__ == "__main__":
    base = Path(__file__).resolve().parents[1]
    handler = functools.partial(Handler, directory=base)
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=None if os.environ.get("WE_USE_PLAYWRIGHT_CHROMIUM") else shutil.which("chromium"))
        try:
            check(browser, f"http://127.0.0.1:{server.server_port}/")
            print("PASS: verified-account wallets, link, balances, archive/restore, old-schema fallback; 320 dark / 390 light")
        finally:
            browser.close()
            server.shutdown()
