"""Проверка категорий и бюджетов отдельного журнала с подставным API и двумя профилями."""
import functools
import http.server
import json
import re
import os
import shutil
import threading
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def check(browser, base):
    cats, calls, page_errors = {}, [], []
    accounts = [{"id":"shared-card","owner":"author","scope":"shared","kind":"card","name":"Общая карта","archived_at":None,"balance":"0"}]
    entries = {"old":{"id":"old","owner":"author","scope":"personal","kind":"expense","title":"Прежняя запись",
                       "date":"2026-01-01","amount":100,"wallet_id":None,"category_id":None}}
    list_ready, link_ready = True, True
    limits, budgets_ready, lose_budget_reply = {}, False, False

    def route(request):
        nonlocal lose_budget_reply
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
            result = {"access_token":actor,"refresh_token":"fixture","expires_in":3600,
                      "user":{"id":actor,"email":email,"email_confirmed_at":"2026-01-01T10:00:00Z"}}
        else:
            actor = req.headers["authorization"].removeprefix("Bearer ")
            name = endpoint.rsplit("/", 1)[1]
            calls.append((actor,name,payload))
            if name == "we_client_features":
                result = {"wallets":True,"categories":True,"budgets":True}
            elif name == "we_pair_state":
                result = {"id":"pair","members":2}
            elif name == "we_entry_list":
                result = [e for e in entries.values() if (e["scope"] == "shared" or e["owner"] == actor)
                          and not e.get("deleted_at")]
            elif name == "we_entry_trash":
                result = [e for e in entries.values() if e["owner"] == actor and e.get("deleted_at")]
            elif name in ("we_entry_to_trash", "we_entry_restore"):
                item = entries[payload["p_id"]]
                assert item["owner"] == actor
                item["deleted_at"] = "2028-02-15T12:15:00Z" if name.endswith("_trash") else None
                item["expires_at"] = "2028-03-16T12:15:00Z"
                result = {"id":item["id"]}
            elif name == "we_budget_list":
                if not budgets_ready:
                    status, result = 404, {"code":"PGRST202","message":"Function missing"}
                else:
                    month, result = payload["p_month"], []
                    for c in cats.values():
                        if c["kind"] != "expense" or (c["scope"] == "personal" and c["owner"] != actor):
                            continue
                        limit = limits.get((c["id"],month))
                        spent = sum(e["amount"] for e in entries.values() if e["kind"] == "expense"
                                    and not e.get("deleted_at") and e.get("category_id") == c["id"]
                                    and e["scope"] == c["scope"] and e["date"].startswith(month+"-"))
                        if not c["archived_at"] or spent or limit:
                            result.append({k:c[k] for k in ("owner","scope","name","archived_at")} |
                                          {"category_id":c["id"],"limit_amount":limit,"spent_amount":str(spent)})
            elif name == "we_budget_save":
                c = cats[payload["p_category_id"]]
                assert budgets_ready and c["owner"] == actor and not c["archived_at"] and c["kind"] == "expense"
                key, value = (c["id"],payload["p_month"]), payload["p_limit"]
                assert isinstance(value,str) and value.isdigit()
                if limits.get(key) not in (payload["p_expected"],value):
                    status, result = 409, {"code":"PT409"}
                else:
                    limits[key] = value
                    if lose_budget_reply:
                        lose_budget_reply = False
                        return request.abort("failed")
                    result = {"category_id":c["id"],"limit_amount":value}
            elif name == "we_wallet_list":
                result = accounts
            elif (name == "we_category_list" and not list_ready) or (name == "we_entry_save_with_category" and not link_ready):
                status, result = 404, {"code":"PGRST202","message":"Function missing"}
            elif name == "we_category_list":
                result = [c for c in cats.values() if c["scope"] == "shared" or c["owner"] == actor]
            elif name == "we_category_save":
                ident = payload["p_id"]
                prev = cats.get(ident)
                assert not prev or (prev["owner"] == actor and not prev["archived_at"]
                                    and prev["scope"] == payload["p_scope"] and prev["kind"] == payload["p_kind"])
                cats[ident] = {"id":ident,"owner":actor,"scope":payload["p_scope"],"kind":payload["p_kind"],
                               "name":payload["p_name"],"archived_at":None}
                result = {"id":ident}
            elif name == "we_category_set_archived":
                cat = cats[payload["p_id"]]
                assert cat["owner"] == actor
                cat["archived_at"] = "2026-01-01T10:00:00Z" if payload["p_archived"] else None
                result = {"id":cat["id"]}
            elif name in ("we_entry_save", "we_entry_save_with_wallet", "we_entry_save_with_category"):
                ident = payload["p_id"]
                prev = entries.get(ident)
                cat_id = payload.get("p_category_id")
                if cat_id:
                    c = cats[cat_id]
                    assert c["scope"] == payload["p_scope"] and c["kind"] == payload["p_kind"]
                    assert c["owner"] == actor or c["scope"] == "shared"
                    assert not c["archived_at"] or (prev and prev["category_id"] == cat_id)
                assert name == "we_entry_save_with_category" or not (prev and prev["category_id"])
                item = {key:payload["p_"+key] for key in ("id","scope","kind","date","amount","title")}
                item.update(owner=actor,wallet_id=payload.get("p_wallet_id"),category_id=cat_id)
                entries[ident] = item
                result = item
            else:
                raise AssertionError("Unexpected RPC: " + name)
        request.fulfill(status=status,content_type="application/json",body=json.dumps(result))

    def button(page, name):
        return page.get_by_role("button",name=name,exact=True)

    def signed_in(actor,width,theme):
        context = browser.new_context(viewport={"width":width,"height":790},is_mobile=True,has_touch=True,
                                      color_scheme=theme,service_workers="block")
        context.set_default_timeout(6000)
        context.route("**/*",route)
        page = context.new_page()
        page.on("pageerror",lambda error: page_errors.append(str(error)))
        page.on("dialog",lambda dialog: dialog.accept())
        page.clock.set_fixed_time(datetime(2028,2,15,12,tzinfo=timezone.utc))
        if actor == "author":
            page.add_init_script("""localStorage.setItem('we-money-v1',
              JSON.stringify({viewer:'max',settings:{onboarded:true}}))""")
            page.goto(base)
            page.locator("[data-settings-hub]").click()
            page.get_by_role("link",name="Отдельные аккаунты",exact=False).click()
        else:
            page.goto(base+"?go=secureAccounts")
        page.get_by_label("URL проекта").fill(base)
        page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
        button(page,"Сохранить настройки").click()
        page.get_by_label("Электронная почта").fill(actor+"@example.test")
        page.get_by_label("Пароль").fill("synthetic-password")
        button(page,"Войти по почте").click()
        expect(page.locator(".sa-account-menu summary")).to_be_visible()
        return context,page

    def open_categories(page):
        if not button(page,"Категории").is_visible():
            button(page,"Операции").click()
        button(page,"Категории").click()
        expect(page.get_by_role("heading",name="Категории",exact=True)).to_be_focused()

    def create(page,name,kind):
        button(page,"Добавить категорию").click()
        page.get_by_label("Название категории").fill(name)
        page.locator("select[name=kind]").select_option(kind)
        button(page,"Сохранить категорию").click()
        expect(page.get_by_text(name,exact=True)).to_be_visible()
        return next(c["id"] for c in cats.values() if c["name"] == name)

    def entry_form(page,title):
        button(page,"Добавить операцию").click()
        page.get_by_label("Название",exact=True).fill(title)
        page.get_by_label("Сумма, ₽").fill("10,50")
        page.locator("select[name=wallet_id]").select_option("shared-card")

    picker = lambda page: page.locator("select[name=category_id]")
    kind_choice = lambda page: page.locator("select[name=kind]")

    ca, author = signed_in("author",320,"dark")
    cb, partner = signed_in("partner",390,"light")
    open_categories(author)
    create(author,"Личные продукты","expense")
    button(author,"Общие").click()
    expense = create(author,"Общие покупки","expense")
    income = create(author,"Общие поступления","income")
    assert entries["old"]["category_id"] is None

    button(partner,"Общие").click()
    open_categories(partner)
    expect(partner.get_by_text("Общие покупки",exact=True)).to_be_visible()
    expect(partner.get_by_text("Личные продукты",exact=True)).to_have_count(0)
    expect(button(partner,"Изменить категорию: Общие покупки")).to_have_count(0)
    expect(button(partner,"В архив: Общие покупки")).to_have_count(0)
    for page,width in ((author,320),(partner,390)):
        assert page.evaluate("document.documentElement.scrollWidth") == width
    button(partner,"К операциям").click()
    entry_form(partner,"Кофе")
    expect(picker(partner).locator("option")).to_have_count(2)
    picker(partner).select_option(expense)
    button(partner,"Сохранить").click()
    expect(partner.get_by_text("Кофе",exact=True)).to_be_visible()
    entry = next(item for item in entries.values() if item["title"] == "Кофе")
    assert (entry["category_id"],entry["wallet_id"]) == (expense,"shared-card")

    button(author,"В архив: Общие покупки").click()
    expect(author.get_by_role("heading",name="Архив категорий")).to_be_visible()
    entry_form(partner,"Не сохраняем")
    expect(picker(partner).locator("option")).to_have_count(1)
    button(partner,"Отмена").click()
    partner.get_by_role("button", name=re.compile(r"^Изменить: Кофе · ")).click()
    expect(picker(partner)).to_have_value(expense)
    expect(picker(partner).locator("option:checked")).to_contain_text("В архиве")
    button(partner,"Сохранить").click()
    expect(partner.get_by_text("Кофе",exact=True)).to_be_visible()
    assert entries[entry["id"]]["category_id"] == expense

    partner.get_by_role("button", name=re.compile(r"^Изменить: Кофе · ")).click()
    kind_choice(partner).select_option("income")
    expect(picker(partner)).to_have_value("")
    expect(picker(partner).locator("option")).to_have_count(2)
    expect(partner.get_by_text("Для нового типа выберите другую",exact=False)).to_be_visible()
    kind_choice(partner).select_option("expense")
    expect(picker(partner)).to_have_value(expense)
    kind_choice(partner).select_option("income")
    picker(partner).select_option(income)
    button(partner,"Сохранить").click()
    expect(partner.get_by_text("Кофе",exact=True)).to_be_visible()
    assert (entries[entry["id"]]["kind"],entries[entry["id"]]["category_id"],entries[entry["id"]]["wallet_id"]) == (
        "income",income,"shared-card")

    button(author,"Из архива: Общие покупки").click()
    button(author,"Изменить категорию: Общие покупки").click()
    expect(author.locator("select[name=kind]")).to_have_count(0)
    author.get_by_label("Название категории").fill("Общие продукты")
    button(author,"Сохранить категорию").click()
    expect(author.get_by_text("Общие продукты",exact=True)).to_be_visible()
    assert cats[expense]["scope"] == "shared" and cats[expense]["kind"] == "expense"

    link_ready = False
    entry_form(partner,"Не потерять категорию")
    picker(partner).select_option(expense)
    button(partner,"Сохранить").click()
    expect(partner.get_by_role("alert")).to_contain_text("SQL")
    assert not any(e["title"] == "Не потерять категорию" for e in entries.values())
    assert calls[-1][1] == "we_entry_save_with_category"
    button(partner,"Отмена").click()

    list_ready = False
    saves = sum(name.startswith("we_entry_save") for _,name,_ in calls)
    partner.get_by_role("button", name=re.compile(r"^Изменить: Кофе · ")).click()
    expect(partner.get_by_text("Текущая категория сохранится",exact=False)).to_be_visible()
    kind_choice(partner).select_option("expense")
    button(partner,"Сохранить").click()
    expect(partner.get_by_role("alert")).to_contain_text("сначала загрузите список категорий")
    assert sum(name.startswith("we_entry_save") for _,name,_ in calls) == saves
    assert entries[entry["id"]]["category_id"] == income
    button(partner,"Отмена").click()
    expect(button(partner,"Категории")).to_be_disabled()
    entry_form(partner,"Обычная запись")
    expect(picker(partner)).to_have_count(0)
    button(partner,"Сохранить").click()
    expect(partner.get_by_text("Обычная запись",exact=True)).to_be_visible()
    assert [p["p_title"] for _,n,p in calls if n == "we_entry_save_with_wallet"] == ["Обычная запись"]
    def open_budgets(page):
        if not button(page,"Бюджеты").is_visible():
            button(page,"Операции").click()
        button(page,"Бюджеты").click()
        expect(page.get_by_role("heading",name="Бюджеты",exact=True)).to_be_focused()

    expect(button(partner,"Бюджеты")).to_be_disabled()
    assert not any(actor == "partner" and name == "we_budget_list" for actor,name,_ in calls)
    expect(partner.get_by_text("Обычная запись",exact=True)).to_be_visible()
    assert not any(name == "we_budget_save" for _,name,_ in calls)
    budgets_ready = list_ready = link_ready = True

    button(author,"К операциям").click()
    open_budgets(author)
    period = author.locator("#sa-budget-month")
    expect(period).to_have_attribute("datetime","2028-02")
    button(author,"Задать лимит: Личные продукты").click()
    amount = author.get_by_label("Месячный лимит, ₽")
    expect(amount).to_be_focused()
    amount.fill("120,50")
    button(author,"Сохранить лимит").click()
    expect(author.get_by_role("status")).to_contain_text("Месячный лимит сохранён")
    button(author,"Общие").click()
    button(author,"Задать лимит: Общие продукты").click()
    amount.fill("10")
    lose_budget_reply = True
    save_limit = button(author,"Сохранить лимит")
    save_limit.click()
    expect(author.get_by_role("alert")).to_contain_text("Сохранение не подтверждено")
    save_limit.click()
    expect(author.get_by_role("status")).to_contain_text("Месячный лимит сохранён")
    attempts = [p for _,n,p in calls if n == "we_budget_save"][-2:]
    assert attempts[0] == attempts[1] == {
        "p_category_id":expense,"p_month":"2028-02","p_limit":"1000","p_expected":None}
    button(author,"Изменить лимит: Общие продукты").click()
    limits[(expense,"2028-02")] = "900"
    amount.fill("9,50")
    save_limit.click()
    expect(author.get_by_role("status")).to_contain_text("Лимит уже изменили")
    assert limits[(expense,"2028-02")] == "900"

    if not partner.locator(".sa-account-menu").evaluate("el => el.open"):
        partner.locator(".sa-account-menu summary").click()
    button(partner,"Проверить дополнительные разделы").click()
    partner.locator(".sa-account-menu summary").click()
    button(partner,"Операции").click()
    expect(button(partner,"Категории")).to_be_enabled()
    expect(button(partner,"Бюджеты")).to_be_enabled()
    entry_form(partner,"Расход в бюджет")
    partner.locator("input[name=date]").fill("2028-02-29")
    picker(partner).select_option(expense)
    button(partner,"Сохранить").click()
    expect(partner.get_by_text("Расход в бюджет",exact=True)).to_be_visible()
    open_budgets(partner)
    expect(partner.get_by_text("Превышение на 1,50 ₽",exact=True)).to_be_visible()
    expect(button(partner,"Изменить лимит: Общие продукты")).to_have_count(0)
    expect(partner.get_by_text("Личные продукты",exact=True)).to_have_count(0)
    expect(partner.get_by_text("Общие поступления",exact=True)).to_have_count(0)
    button(partner,"Следующий месяц").click()
    expect(partner.locator("#sa-budget-month")).to_be_focused()
    expect(partner.get_by_text("Лимит не задан",exact=True)).to_be_visible()
    button(partner,"Предыдущий месяц").click()
    expect(partner.get_by_text("Превышение на 1,50 ₽",exact=True)).to_be_visible()
    for page,width in ((author,320),(partner,390)):
        assert page.evaluate("document.documentElement.scrollWidth") == width
    button(partner,"К операциям").click()
    button(partner,"Операции").click()
    button(partner,"В корзину: Расход в бюджет").click()
    open_budgets(partner)
    expect(partner.get_by_text("Осталось 9 ₽",exact=True)).to_be_visible()
    button(partner,"К операциям").click()
    partner.locator(".sa-account-menu summary").click()
    button(partner,"Корзина").click()
    button(partner,"Восстановить: Расход в бюджет").click()
    expect(partner.get_by_role("status")).to_contain_text("Операция восстановлена")
    button(partner,"Общие").click()
    open_budgets(partner)
    expect(partner.get_by_text("Превышение на 1,50 ₽",exact=True)).to_be_visible()

    button(author,"К операциям").click()
    button(author,"Общие").click()
    open_categories(author)
    button(author,"В архив: Общие продукты").click()
    expect(author.get_by_role("heading",name="Архив категорий")).to_be_visible()
    button(author,"К операциям").click()
    open_budgets(author)
    expect(author.get_by_text("Категория в архиве",exact=True)).to_be_visible()
    expect(author.get_by_text("Превышение на 1,50 ₽",exact=True)).to_be_visible()
    expect(button(author,"Изменить лимит: Общие продукты")).to_have_count(0)
    assert not page_errors, page_errors
    ca.close()
    cb.close()


if __name__ == "__main__":
    base = Path(__file__).resolve().parents[1]
    handler = functools.partial(Handler,directory=base)
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        executable = os.getenv("CHROMIUM_PATH")
        if not executable and not os.getenv("WE_USE_PLAYWRIGHT_CHROMIUM"):
            executable = shutil.which("chromium")
        browser = pw.chromium.launch(executable_path=executable)
        try:
            check(browser, f"http://127.0.0.1:{server.server_port}/")
            print("PASS: categories plus monthly budgets, scope/isolation, archive/trash, retries and old-schema fallback; 320 dark / 390 light")
        finally:
            browser.close()
            server.shutdown()
