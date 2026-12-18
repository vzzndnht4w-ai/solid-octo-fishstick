"""Два синтетических входа через secureAccounts; маршруту требуется общий модуль «Планы»."""
import datetime
import functools
import http.server
import json
import os
import shutil
import threading
import uuid
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import expect, sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def check(browser, base):
    assert base.startswith("http://127.0.0.1:")
    schedules, calls, errors = {}, [], []
    ready = True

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
            result = {"access_token":actor,"refresh_token":"fixture","expires_in":3600,
                      "user":{"id":actor,"email":email,"email_confirmed_at":"2026-01-01T10:00:00Z"}}
        else:
            actor = req.headers["authorization"].removeprefix("Bearer ")
            name = endpoint.rsplit("/", 1)[1]
            calls.append(name)
            if name == "we_client_features":
                result = {"wallets":True,"categories":True,"budgets":True,"goals":True,"schedules":True}
            elif name == "we_pair_state":
                result = {"id":"pair","members":2}
            elif name in ("we_entry_list","we_wallet_list"):
                result = []
            elif name == "we_schedule_list":
                if ready:
                    result = [p for p in schedules.values() if p["scope"] == "shared" or p["owner"] == actor]
                else:
                    status,result = 404,{"code":"PGRST202","message":"Function missing"}
            elif name == "we_schedule_save":
                ident = payload["p_id"]
                prev = schedules.get(ident)
                assert not prev or (prev["owner"] == actor and prev["revision"] == payload["p_expected"])
                schedules[ident] = {key:payload["p_"+key] for key in ("id","scope","kind","title","amount","cadence","subscription")}
                schedules[ident].update(start_date=payload["p_start"],owner=actor,
                    paused=prev["paused"] if prev else False,revision=str(uuid.uuid4()))
                result = ident
            elif name == "we_schedule_set_paused":
                plan = schedules[payload["p_id"]]
                assert plan["owner"] == actor and plan["revision"] == payload["p_expected"]
                plan.update(paused=payload["p_paused"],revision=str(uuid.uuid4()))
                result=plan["id"]
            else:
                raise AssertionError("Unexpected RPC: "+name)
        request.fulfill(status=status,content_type="application/json",body=json.dumps(result))

    def button(page, name):
        return page.get_by_role("button",name=name,exact=True)

    def signed_in(actor,width,theme):
        context=browser.new_context(viewport={"width":width,"height":790},is_mobile=True,has_touch=True,
                                   color_scheme=theme,timezone_id="UTC",service_workers="block")
        context.set_default_timeout(6000)
        context.route("**/*",route)
        page=context.new_page()
        page.on("pageerror",lambda e: errors.append(str(e)))
        page.goto(base+"?go=secureAccounts")
        page.get_by_label("URL проекта").fill(base)
        page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
        button(page,"Сохранить настройки").click()
        page.get_by_label("Электронная почта").fill(actor+"@example.test")
        page.get_by_label("Пароль").fill("synthetic-password")
        button(page,"Войти по почте").click()
        expect(button(page,"Планы")).to_be_visible()
        return context,page

    def calendar(page, monthly=False):
        button(page,"Планы").click()
        label="Регулярные платежи" if monthly else "Календарь платежей"
        button(page,label).click()
        expect(page.get_by_role("heading",name=label,exact=True)).to_be_focused()

    def create(page,name,amount,day,monthly=False):
        button(page,"Добавить план").click()
        expect(page.get_by_label("Название платежа")).to_be_focused()
        page.get_by_label("Название платежа").fill(name)
        page.get_by_label("Сумма плана, ₽").fill(amount)
        page.get_by_label("Дата первого платежа").fill(day)
        if monthly:
            page.get_by_label("Периодичность").select_option("monthly")
            page.get_by_label("Подписка",exact=True).select_option("yes")
        button(page,"Сохранить план").click()
        expect(page.get_by_role("region",name="Шаблоны платежей")).to_contain_text(name)

    ca,author=signed_in("author",320,"dark")
    cb,partner=signed_in("partner",390,"light")
    today=datetime.datetime.now(datetime.timezone.utc).date()
    next_month=(today.replace(day=28)+datetime.timedelta(days=4)).replace(day=1)
    first=today if today.day <= 28 else next_month
    calendar(author)
    create(author,"Личная покупка","90071992547409,93",today.isoformat())
    assert any(p["amount"]=="9007199254740993" for p in schedules.values())
    calendar(author,monthly=True)
    expect(author.get_by_text("Личная покупка",exact=True)).to_have_count(0)
    expect(author.get_by_role("region",name="Ближайшие платежи")).to_have_count(0)
    button(author,"К планам").click()
    expect(button(author,"Регулярные платежи")).to_be_focused()
    calendar(author)
    button(author,"Общие планы").click()
    create(author,"Общая подписка","3,10",first.isoformat(),monthly=True)
    button(author,"Подписки").click()
    upcoming=lambda page: page.get_by_role("region",name="Ближайшие платежи")
    expect(upcoming(author)).to_contain_text("Общая подписка")
    calendar(partner)
    expect(partner.get_by_text("Личная покупка",exact=True)).to_have_count(0)
    button(partner,"Общие планы").click()
    expect(upcoming(partner)).to_contain_text("Общая подписка")
    expect(button(partner,"Изменить план: Общая подписка")).to_have_count(0)
    expect(button(partner,"На паузу: Общая подписка")).to_have_count(0)
    button(author,"На паузу: Общая подписка").click()
    expect(upcoming(author)).to_contain_text("Предстоящих платежей нет.")
    button(author,"Возобновить: Общая подписка").click()
    expect(upcoming(author)).to_contain_text("Общая подписка")
    button(author,"Изменить план: Общая подписка").click()
    author.get_by_label("Название платежа").fill("Общая подписка 2")
    button(author,"Сохранить план").click()
    expect(upcoming(author)).to_contain_text("Общая подписка 2")
    calendar(partner,monthly=True)
    button(partner,"Общие планы").click()
    expect(partner.get_by_role("region",name="Шаблоны платежей")).to_contain_text("Общая подписка 2")
    expect(partner.get_by_role("region",name="Ближайшие платежи")).to_have_count(0)
    assert len(schedules)==2 and not any(name.startswith("we_entry_save") for name in calls)
    for page,width in ((author,320),(partner,390)):
        assert page.evaluate("document.documentElement.scrollWidth")==width
    ready=False
    button(partner,"Обновить").click()
    expect(partner.get_by_text("Календарь пока не подключён.",exact=False)).to_be_visible()
    expect(button(partner,"Добавить план")).to_have_count(0)
    button(partner,"К планам").click()
    expect(partner.get_by_role("heading",name="Планы",exact=True)).to_be_focused()
    expect(button(partner,"Регулярные платежи")).to_be_disabled()
    expect(button(partner,"Календарь платежей")).to_be_disabled()
    assert not errors, errors
    ca.close()
    cb.close()


def main():
    directory=Path(__file__).resolve().parents[1]
    handler=functools.partial(Handler,directory=directory)
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server,sync_playwright() as p:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        path=os.getenv("CHROMIUM_PATH")
        if not path and os.getenv("WE_USE_PLAYWRIGHT_CHROMIUM")!="1":
            path=shutil.which("chromium") or shutil.which("google-chrome")
        browser=p.chromium.launch(executable_path=path)
        check(browser,f"http://127.0.0.1:{server.server_port}/")
        browser.close()
        server.shutdown()
    print("PASS: secure calendar two-account scope, exact amounts, pause, edit, no journal writes, 320/390")


if __name__=="__main__":
    main()
