"""Запуск из корня проекта через python test/mobile-smoke.py (Playwright и Chromium)."""
import functools
import http.server
import shutil
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check(browser, url, width, height, theme):
    ctx = browser.new_context(viewport=dict(width=width, height=height),
                              color_scheme=theme, reduced_motion='reduce', is_mobile=True)
    ctx.route('https://**', lambda route: route.abort())
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(url)
    page.evaluate("()=>navigator.serviceWorker.ready.then(()=>true)")
    page.evaluate("""async () => {
        const {store} = await import('./store.js');
        store.mutate(s => {s.viewer='max'; s.settings.onboarded=true});
    }""")
    page.click('[data-act=income]')
    assert page.locator('#f-save').inner_text() == 'Добавить доход'
    page.click('[data-exit]')
    page.click('[data-tab=add]')
    page.click('#f-save')
    assert page.locator('#f-error').bounding_box()['y'] < height - 90
    assert page.locator('#f-amount').evaluate('el => document.activeElement === el')
    page.fill('#f-amount', '135,50')
    page.click('.choose-category summary')
    page.click('[data-v="Транспорт"]')
    page.locator('.choose-category summary').nth(1).click()
    page.click('[data-chips=paidFrom] [data-v=joint]')
    page.locator('.choose-category summary').nth(1).click()
    page.fill('#f-share', '60')
    assert '81,30' in page.locator('#f-sharelabel').inner_text()
    page.click('[data-share="50"]')
    assert page.locator('#f-share').input_value() == '50'
    page.click('#f-save')
    page.wait_for_selector('#fq')
    tx = page.evaluate("async () => (await import('./store.js')).store.get().txs.at(-1)")
    assert tx['paidFrom'] == 'joint' and tx['amount'] == 13550 and tx['shareMax'] == 50
    page.click('[data-tab=home]')
    page.wait_for_selector('[data-eye]')
    assert page.evaluate('document.body.scrollWidth') == width
    page.click('[data-eye]')
    assert '₽' not in page.locator('main').inner_html()
    page.click('[data-eye]')
    page.click('[data-tab=plans]')
    page.click('[data-go=stats]')
    assert page.locator('[aria-current=page]').get_attribute('data-tab') == 'plans'
    page.click('[data-back]')
    page.click('[data-tab=accounts]')
    page.click('[data-ac-go=manage]')
    assert page.locator('[aria-current=page]').get_attribute('data-tab') == 'accounts'
    page.click('[data-tab=feed]')
    page.click('.feed-tools summary')
    page.click('[data-feed-go=imports]')
    assert page.locator('[aria-current=page]').get_attribute('data-tab') == 'feed'
    page.click('[data-tab=home]')
    page.click('[data-settings-hub]')
    for destination in ('profile', 'settings', 'inbox', 'sync', 'notifications', 'data'):
        assert page.locator(f'[data-go={destination}]').is_visible()
    page.close()
    ctx.set_offline(True)
    page = ctx.new_page()
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(url + '?go=budgets')
    button = page.locator('[data-cat="Продукты"]')
    button.focus()
    page.keyboard.press('Enter')
    page.wait_for_selector('#b-amount:focus')
    page.keyboard.press('Shift+Tab')
    assert page.evaluate("!!document.activeElement.closest('dialog')")
    page.keyboard.press('Escape')
    page.wait_for_selector('dialog', state='detached')
    assert button.evaluate('el => document.activeElement === el')
    assert not errors, errors
    ctx.close()
    print(width, theme, 'OK')


handler = functools.partial(Handler, directory=str(Path(__file__).resolve().parents[1]))
with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=shutil.which('chromium'))
            for size in [(320, 660, 'dark'), (390, 844, 'light')]:
                check(browser, f'http://127.0.0.1:{server.server_port}/', *size)
            browser.close()
    finally:
        server.shutdown()
