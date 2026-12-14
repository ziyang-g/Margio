"""Run after npm run build with Python Playwright and Chromium installed.

Uses an isolated browser context and synthetic books, never the user's library.
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

PANEL = Path(__file__).resolve().parents[1] / "plugins/codex-reader/dist/reader.html"


def check_reader(page):
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_content("<style>section{break-after:page}</style>" +
                     "".join(f"<section>Page {n}</section>" for n in range(1, 11)))
    pdf = page.pdf()
    text = "\n\n".join(f"{i} 这是自动生成的测试段落，目的是观察一下阅读器在长文下的表现。" for i in range(16000))
    page.goto(PANEL.as_uri())
    page.wait_for_selector("#empty-add")
    page.set_input_files("#file", [
        dict(name="测试.pdf", mimeType="application/pdf", buffer=pdf),
        dict(name="长文.txt", mimeType="text/plain", buffer=text.encode()),
        dict(name="章节.md", mimeType="text/markdown", buffer=("# 第一章\n\n" + "正文\n\n" * 100).encode()),
    ])
    page.click("#dismiss-import")
    assert page.locator(".book-title").count() == 3

    def read(title):
        page.locator(".book-title", has_text=title).click()
        page.wait_for_selector("#reading-area")

    def back():
        page.click("#back-library")
        page.wait_for_selector(".book-title")
        page.wait_for_function("document.querySelector('#status').textContent === ''")

    read("测试")
    page.wait_for_selector("main article.pdf-book canvas")
    page.keyboard.press("ArrowRight")
    page.wait_for_selector('.pdf-page[data-page="2"] canvas')
    assert page.input_value("#pdf-page") == "2"
    for number in ("10", "2"):
        page.fill("#pdf-page", number)
        page.press("#pdf-page", "Enter")
        page.wait_for_selector(f'.pdf-page[data-page="{number}"] canvas')
        page.wait_for_timeout(400)  # Wait for scroll tracking and PDF persistence.
        assert page.input_value("#pdf-page") == number
        assert page.inner_text("#progress") == f"{int(number) * 10}%"
    page.click("#pdf-zoom-in")
    assert page.input_value("#pdf-zoom") == "105"
    page.fill("#pdf-zoom", "125")
    page.press("#pdf-zoom", "Enter")
    page.wait_for_function("""() => {
        const area = document.querySelector('main');
        area.scrollLeft = 100;
        return area.scrollLeft > 0 && document.documentElement.scrollWidth === innerWidth;
    }""")
    def check_resize(selector):
        canvas = page.locator(selector)
        width = canvas.evaluate("el => el.offsetWidth")
        page.set_viewport_size({"width": 540, "height": 760})
        page.wait_for_timeout(350)
        assert canvas.evaluate("el => el.offsetWidth") == width
        assert page.locator("main").evaluate("el => el.scrollWidth === el.clientWidth")
        assert page.input_value("#pdf-zoom") == "125"
        assert page.input_value("#pdf-page") == "2"
        page.set_viewport_size({"width": 360, "height": 760})
        page.wait_for_timeout(300)
    check_resize('.pdf-page[data-page="2"] canvas')
    page.click("#toolbar-toggle")
    page.select_option("#pdf-mode", "page")
    page.wait_for_selector('#pdf-canvas[data-page="2"]')
    check_resize("#pdf-canvas")
    page.fill("#pdf-zoom", "113%")
    page.press("#pdf-zoom", "Tab")
    assert page.input_value("#pdf-zoom") == "113"
    for value in ["abc", ""]:
        page.fill("#pdf-zoom", value)
        page.press("#pdf-zoom", "Enter")
        assert page.input_value("#pdf-zoom") == "113"
    page.fill("#pdf-zoom", "167")
    page.press("#pdf-zoom", "Escape")
    assert page.input_value("#pdf-zoom") == "113"
    page.click("#pdf-zoom-out")
    assert page.input_value("#pdf-zoom") == "108"
    page.click("#pdf-zoom-reset")
    assert page.input_value("#pdf-zoom") == "100"
    page.set_viewport_size({"width": 540, "height": 760})
    page.wait_for_function("document.querySelector('#pdf-canvas')?.offsetWidth > 450")
    page.set_viewport_size({"width": 360, "height": 760})
    page.wait_for_function("document.querySelector('#pdf-canvas')?.offsetWidth < 320")
    page.click("#pdf-next")
    page.wait_for_selector('#pdf-canvas[data-page="3"]')
    back()
    read("测试")
    page.wait_for_selector('#pdf-canvas[data-page="3"]')
    back()

    read("长文")
    page.wait_for_selector("#book-content p")
    page.evaluate("""() => {
        window.lookups = 0;
        const measure = Element.prototype.getBoundingClientRect;
        Element.prototype.getBoundingClientRect = function() {
            if (this.tagName === 'P') window.lookups++;
            return measure.call(this);
        };
        const area = document.querySelector('main');
        area.scrollTop = area.scrollHeight * 0.9;
    }""")
    page.wait_for_function("lookups > 0")
    lookups = page.evaluate("lookups")
    assert lookups <= 20, lookups
    # Simulate leaving before either debounce timer has fired.
    page.evaluate("""() => {
        const area = document.querySelector('main');
        area.scrollTop = area.scrollHeight * 0.6;
        const theme = document.querySelector('#theme');
        theme.value = 'paper';
        theme.dispatchEvent(new Event('change'));
    }""")
    page.wait_for_function("document.querySelector('#progress').textContent === '60%'")
    page.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide'))")
    page.wait_for_timeout(150)
    page.reload()
    page.wait_for_selector("#book-content p")
    page.wait_for_function("document.querySelector('#progress').textContent === '60%'")
    assert page.input_value("#theme") == "paper"
    back()
    for _ in range(2):
        read("章节")
        page.wait_for_selector("#book-content h1")
        assert page.locator("main").evaluate("area => area.scrollTop") == 0
        back()
    assert not errors, errors
    print(f"PASS · PDF navigation/zoom, TXT resume ({lookups} measurements), theme and Markdown start")


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        try:
            check_reader(browser.new_page(viewport={"width": 360, "height": 760}, locale="zh-CN"))
        finally:
            browser.close()
