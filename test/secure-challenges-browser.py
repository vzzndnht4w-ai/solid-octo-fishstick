"""Два участника и посторонний через настоящее меню «Планы», без реального API."""
import datetime
import functools
import http.server
import json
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
    assert base.startswith("http://127.0.0.1:")
    day=datetime.datetime.now(datetime.timezone.utc).date()
    today=day.isoformat()
    end=(day+datetime.timedelta(days=6)).isoformat()
    roster="a"*64
    records, marks, errors, calls={},set(),[],[]
    ready=True

    def route(request):
        req=request.request
        if not req.url.startswith(base):
            return request.abort()
        endpoint=urlparse(req.url).path
        if not endpoint.startswith(("/auth/","/rest/")):
            return request.continue_()
        payload=req.post_data_json if req.post_data else {}
        status=200
        if endpoint=="/auth/v1/token":
            email=payload["email"]; actor=email.split("@")[0]
            assert actor in ("author","partner","outsider")
            result={"access_token":actor,"refresh_token":"fixture","expires_in":3600,
                    "user":{"id":actor,"email":email,"email_confirmed_at":"2026-01-01T10:00:00Z"}}
        else:
            actor=req.headers["authorization"].removeprefix("Bearer ")
            name=endpoint.rsplit("/",1)[1]
            calls.append(name)
            if name=="we_client_features":
                result=dict(wallets=True,categories=True,budgets=True,goals=True,schedules=True,challenges=True)
            elif name=="we_pair_state":
                result={"id":"pair","members":2} if actor!="outsider" else {"id":"different","members":1}
            elif name in ("we_entry_list","we_wallet_list"):
                result=[]
            elif name=="we_challenge_list":
                if not ready:
                    status,result=404,{"code":"PGRST202","message":"Function missing"}
                elif actor=="outsider":
                    result={"day":today,"roster":None,"challenges":[]}
                else:
                    result={"day":today,"roster":roster,"challenges":[
                        dict(id=ident,kind=kind,start_date=today,end_date=end,created_by_me=actor==author,
                             days=[dict(day=today,mine=(ident,actor) in marks,
                                        partner=any(key==ident and v!=actor for key,v in marks))]
                             if any(key==ident for key,_ in marks) else [])
                        for ident,(kind,author) in records.items()]}
            elif name=="we_challenge_create":
                assert actor!="outsider" and payload["p_roster"]==roster
                assert payload["p_kind"]=="cafe"
                ident=payload["p_id"]; records[ident]=(payload["p_kind"],actor)
                result=ident
            elif name=="we_challenge_mark":
                assert actor!="outsider" and payload["p_roster"]==roster and payload["p_day"]==today
                assert "actor" not in payload and "p_actor" not in payload
                ident=payload["p_id"]
                marks.add((ident,actor))
                result={"id":ident,"day":today}
            else:
                raise AssertionError("Unexpected RPC: "+name)
        request.fulfill(status=status,content_type="application/json",body=json.dumps(result))

    def button(page,name):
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

    def section(page):
        button(page,"Планы").click()
        button(page,"Челленджи").click()
        expect(page.get_by_role("heading",name="Челленджи",exact=True)).to_be_focused()

    ca,author=signed_in("author",320,"dark")
    cb,partner=signed_in("partner",390,"light")
    co,outsider=signed_in("outsider",390,"dark")
    section(author)
    button(author,"Новый челлендж").click()
    expect(author.get_by_label("Привычка",exact=True)).to_be_focused()
    author.get_by_label("Привычка",exact=True).select_option("cafe")
    button(author,"Начать челлендж").click()
    expect(author.get_by_role("article",name="Неделя без кафе")).to_contain_text("Оба отметили 0 из 7 дней")
    button(author,"Отметить сегодня: Неделя без кафе").click()
    expect(author.get_by_text("Сегодня вы уже отметились.",exact=True)).to_be_visible()
    expect(button(author,"Отметить сегодня: Неделя без кафе")).to_have_count(0)
    section(partner)
    expect(partner.get_by_text("Партнёр сегодня отметился.",exact=True)).to_be_visible()
    button(partner,"Отметить сегодня: Неделя без кафе").click()
    expect(partner.get_by_role("article",name="Неделя без кафе")).to_contain_text("Оба отметили 1 из 7 дней")
    button(author,"Обновить").click()
    expect(author.get_by_role("article",name="Неделя без кафе")).to_contain_text("Оба отметили 1 из 7 дней")
    section(outsider)
    expect(outsider.get_by_text("Чтобы начать, вступите в пару и пригласите второго участника.")).to_be_visible()
    expect(outsider.get_by_text("Неделя без кафе",exact=True)).to_have_count(0)
    expect(button(outsider,"Новый челлендж")).to_have_count(0)
    assert len(marks)==2 and len(records)==1
    assert not any(name.startswith(("we_entry_save","we_transfer_create","we_goal_save")) for name in calls)
    for page,width in ((author,320),(partner,390)):
        assert page.evaluate("document.documentElement.scrollWidth")==width
    ready=False
    button(partner,"Обновить").click()
    expect(partner.get_by_text("Челленджи пока не подключены.",exact=False)).to_be_visible()
    button(partner,"К планам").click()
    expect(button(partner,"Челленджи")).to_be_disabled()
    assert not errors,errors
    ca.close(); cb.close(); co.close()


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
        browser.close(); server.shutdown()
    print("PASS: verified web shell, two synthetic members and outsider, shared progress, no money writes")


if __name__=="__main__":
    main()
