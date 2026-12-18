"""Настоящий веб-вход и «Планы для двоих»; localhost и подставной API."""
import functools
import http.server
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
    plans, receipts, writes, reads, errors = {}, {}, [], [], []
    paired = {"author":"main-pair", "partner":"main-pair", "outsider":"other-pair"}
    drop_reply, migration, list_ready = True, True, True
    private_journal = {"id":"private","owner":"author","scope":"personal","kind":"expense","title":"Контрольный личный расход",
                       "date":"2026-03-03","amount":532}

    def mock(route):
        nonlocal drop_reply
        request = route.request
        if not request.url.startswith(base+"/"):
            return route.abort()
        endpoint = urlparse(request.url).path
        if endpoint == "/auth/v1/token":
            values = request.post_data_json
            if values["password"] != "synthetic-password":
                return route.fulfill(status=400,json={"code":"invalid_credentials"})
            actor = values["email"].split("@")[0]
            assert actor in paired
            return route.fulfill(json={"access_token":actor,"refresh_token":"fixture","expires_in":3600,
                                       "user":{"id":actor,"email":values["email"],"email_confirmed_at":"2026-01-01T10:00:00Z"}})
        if endpoint == "/auth/v1/logout":
            return route.fulfill(json={})
        if not endpoint.startswith("/rest/v1/rpc/"):
            return route.continue_()
        actor = request.headers["authorization"].removeprefix("Bearer ")
        name = endpoint.rsplit("/",1)[1]
        reads.append((actor,name))
        if name == "we_pair_state":
            return route.fulfill(json={"id":paired[actor],"members":2})
        if name == "we_entry_list":
            return route.fulfill(json=[private_journal] if actor == "author" else [])
        if name == "we_client_features":
            return route.fulfill(json={"wallets":True,"transfers":True,"adjustments":True,"categories":True,"budgets":True,
                                       "goals":True,"schedules":True,"purchase_plans":actor != "outsider" or migration,
                                       "financial-date":actor != "outsider","challenges":True})
        if name in ("we_wallet_list","we_category_list","we_budget_list","we_goal_list","we_schedule_list"):
            return route.fulfill(json=[])
        if name == "we_purchase_plan_list":
            if actor == "outsider" and not list_ready:
                return route.fulfill(status=404,json={"code":"PGRST202"})
            items = [
                {**{k:p[k] for k in ("id","title","amount","status","version")},"mine":actor == p["owner"]}
                for p in plans.values() if actor in (p["owner"],p.get("reviewer"))
            ]
            return route.fulfill(json={"paired":True,"partner_ready":True,"plans":items})
        assert name == "we_purchase_plan_apply",name
        params = request.post_data_json
        writes.append(params)
        ident, req, version, action = (params[k] for k in ("p_id","p_request","p_expected","p_action"))
        if req in receipts:
            assert receipts[req] == params
            return route.fulfill(json={"id":ident,"version":version+1})
        previous = plans.get(ident)
        if previous and previous["version"] != version:
            return route.fulfill(status=409,json={})
        if action == "save":
            assert actor == "author" and (not previous or previous["status"] == "draft")
            plans[ident] = {"id":ident,"owner":actor,"title":params["p_title"],"amount":params["p_amount"],
                            "version":version+1,"status":"draft"}
        elif action == "submit":
            assert actor == "author" and previous["status"] == "draft"
            previous.update(reviewer="partner",status="pending",version=version+1)
        elif action in ("approve","reject"):
            assert actor == "partner" and previous["status"] == "pending"
            previous.update(status="approved" if action=="approve" else "rejected",version=version+1)
        else:
            raise AssertionError("Unexpected action")
        receipts[req] = params
        if drop_reply:
            drop_reply = False
            return route.abort("failed")
        route.fulfill(json={"id":ident,"version":version+1})

    def button(page,label):
        return page.get_by_role("button",name=label,exact=True)

    def visit(actor,width,theme):
        context = browser.new_context(viewport={"width":width,"height":780},color_scheme=theme,is_mobile=True,
                                      has_touch=True,service_workers="block")
        context.set_default_timeout(6000)
        context.route("**/*",mock)
        page = context.new_page()
        page.on("pageerror",lambda e: errors.append(str(e)))
        page.add_init_script("""(() => {
          const key = 'we-money-v1', get = Storage.prototype.getItem;
          localStorage.setItem(key, 'SYNTHETIC_OLD_PRIVATE_LEDGER');
          window.legacyReads = [];
          Storage.prototype.getItem = function(k) {
            if (k === key) window.legacyReads.push(k);
            return get.call(this,k);
          };
        })()""")
        page.goto(base+"/?go=secureAccounts")
        expect(button(page,"Планы для двоих")).to_have_count(0)
        page.get_by_label("URL проекта").fill(base)
        page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
        button(page,"Сохранить настройки").click()
        page.get_by_label("Электронная почта").fill(actor+"@example.test")
        if actor == "author":
            page.get_by_label("Пароль").fill("wrong-synthetic-password")
            button(page,"Войти по почте").click()
            expect(page.get_by_role("alert")).to_contain_text("Проверьте почту и пароль")
            expect(button(page,"Планы")).to_have_count(0)
        page.get_by_label("Пароль").fill("synthetic-password")
        button(page,"Войти по почте").click()
        expect(page.get_by_role("heading",name="Мы",exact=True)).to_be_focused()
        button(page,"Планы").click()
        expect(page.get_by_role("heading",name="Планы",exact=True)).to_be_focused()
        for label in ("Прогноз до зарплаты","Бюджеты","Календарь платежей","Регулярные платежи","Цели","Челленджи","Итоги"):
            expect(button(page,label)).to_be_enabled()
        date = button(page,"Финансовое свидание")
        if actor == "outsider":
            expect(date).to_be_disabled()
            expect(date).to_have_accessible_description("Еженедельное обсуждение финансов · Пока недоступно")
        else:
            expect(date).to_be_enabled()
        assert not any(name.startswith(("we_challenge_", "we_financial_date_")) for _,name in reads)
        return context,page

    def open_plans(page):
        button(page,"Планы для двоих").click()
        expect(page.get_by_role("heading",name="Планы для двоих",exact=True)).to_be_focused()

    def draft(page,title_text,amount):
        button(page,"Новая покупка").click()
        title = page.get_by_label("Что купить")
        expect(title).to_be_focused()
        title.fill(title_text)
        page.get_by_label("Плановая сумма, ₽").fill(amount)
        button(page,"Сохранить черновик").click()

    def publish(page,title_text):
        button(page,"Отправить на согласование: "+title_text).click()
        expect(page.get_by_role("heading",name="Отправить на согласование?")).to_be_focused()
        button(page,"Подтвердить").click()
        expect(page.get_by_role("status")).to_contain_text("отправлена партнёру")

    ca, author = visit("author",320,"dark")
    # Other implemented Actions still open the same screens and return focus to their controls.
    for name, heading in (("Бюджеты","Бюджеты"),("Цели","Цели накопления"),("Календарь платежей","Календарь платежей")):
        button(author,name).click()
        expect(author.get_by_role("heading",name=heading,exact=True)).to_be_focused()
        button(author,"К планам").click()
        expect(button(author,name)).to_be_focused()
    open_plans(author)
    title_text = "Кофеварка <для дома>"
    draft(author,title_text,"1 234,56")
    expect(author.get_by_role("status")).to_contain_text("Не удалось узнать результат")
    count = len(plans)
    button(author,"Повторить запрос").click()
    expect(author.get_by_role("status")).to_contain_text("Черновик сохранён")
    assert len(plans) == count == 1 and writes[0] == writes[1] and writes[1]["p_amount"] == "123456"

    cb, partner = visit("partner",390,"light")
    open_plans(partner)
    expect(partner.get_by_text("Действующих предложений пока нет.")).to_be_visible()
    publish(author,title_text)
    expect(button(author,"Согласовать: "+title_text)).to_have_count(0)
    button(partner,"Обновить").click()
    expect(button(partner,"Изменить черновик: "+title_text)).to_have_count(0)
    expect(partner.get_by_text(title_text,exact=True)).to_be_visible()
    button(partner,"Согласовать: "+title_text).click()
    expect(partner.get_by_role("heading",name="Согласовать?")).to_be_focused()
    button(partner,"Подтвердить").click()
    expect(partner.get_by_role("status")).to_contain_text("Расход не записан")
    assert writes[-1]["p_expected"] == 2 and writes[-1]["p_amount"] is None
    button(author,"Обновить").click()
    author.get_by_text("История решений · 1",exact=True).click()
    expect(author.get_by_text("Согласовано · Ваше предложение",exact=True)).to_be_visible()

    draft(author,"Лампа","10")
    expect(author.get_by_role("status")).to_contain_text("Черновик сохранён")
    publish(author,"Лампа")
    button(partner,"Обновить").click()
    button(partner,"Отклонить: Лампа").click()
    expect(partner.get_by_role("heading",name="Отклонить?")).to_be_focused()
    button(partner,"Подтвердить").click()
    expect(partner.get_by_role("status")).to_contain_text("Покупка отклонена.")
    button(author,"К планам").click()
    expect(button(author,"Планы для двоих")).to_be_focused()
    button(author,"Операции").click()
    expect(author.get_by_text(private_journal["title"],exact=True)).to_be_visible()
    expect(author.get_by_text(title_text,exact=True)).to_have_count(0)

    migration = False
    cc, outsider = visit("outsider",375,"light")
    expect(button(outsider,"Планы для двоих")).to_be_disabled()
    assert ("outsider","we_purchase_plan_list") not in reads
    migration = True
    list_ready = False  # Schema cache can still reject an otherwise ready RPC.
    menu = outsider.get_by_label("Аккаунт и настройки")
    menu.click()
    button(outsider,"Проверить дополнительные разделы").click()
    expect(button(outsider,"Планы для двоих")).to_be_enabled()
    menu.click()
    button(outsider,"Планы для двоих").click()
    expect(outsider.get_by_role("alert")).to_contain_text("Планы покупок пока не подключены")
    button(outsider,"К планам").click()
    expect(button(outsider,"Планы для двоих")).to_be_disabled()
    expect(outsider.get_by_role("heading",name="Планы",exact=True)).to_be_focused()
    expect(button(outsider,"Бюджеты")).to_be_enabled()
    list_ready = True
    if not button(outsider,"Проверить дополнительные разделы").is_visible():
        menu.click()
    button(outsider,"Проверить дополнительные разделы").click()
    expect(button(outsider,"Планы для двоих")).to_be_enabled()
    menu.click()
    open_plans(outsider)
    expect(outsider.get_by_text("Действующих предложений пока нет.")).to_be_visible()
    expect(outsider.get_by_text(title_text,exact=True)).to_have_count(0)
    expect(outsider.get_by_text(private_journal["title"],exact=True)).to_have_count(0)

    for page,width in ((author,320),(partner,390),(outsider,375)):
        assert page.evaluate("document.documentElement.scrollWidth") == width
        assert page.evaluate("window.legacyReads") == []
    assert not any(name.startswith("we_entry_save") for _,name in reads)
    assert errors == [],errors
    ca.close()
    cb.close()
    cc.close()


if __name__ == "__main__":
    base = Path(__file__).resolve().parents[1]
    handler = functools.partial(Handler,directory=base)
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server,sync_playwright() as pw:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        path = os.getenv("CHROMIUM_PATH")
        if not path and not os.getenv("WE_USE_PLAYWRIGHT_CHROMIUM"):
            path = shutil.which("chromium")
        browser = pw.chromium.launch(executable_path=path)
        try:
            check(browser,f"http://127.0.0.1:{server.server_port}")
            print("PASS: real web login + Plans hub, submit/approve/reject, draft/pair isolation, stable retry and feature gate; 320/390/375")
        finally:
            browser.close()
            server.shutdown()
