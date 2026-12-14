"""Offline Margio feature checks. Uses the same Python Playwright setup as check-reader-ui."""
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from playwright.sync_api import sync_playwright, expect
import os

PANEL = Path(__file__).resolve().parents[1] / 'plugins/codex-reader/dist/reader.html'


def epub(cover, version=3):
    data = BytesIO()
    with ZipFile(data, 'w', ZIP_DEFLATED) as z:
        z.writestr('mimetype', 'application/epub+zip', compress_type=0)
        z.writestr('META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>')
        nav = '<item id="toc" href="nav.xhtml" properties="nav"/>' if version == 3 else '<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'
        z.writestr('OPS/book.opf', f'''<package xmlns="http://www.idpf.org/2007/opf" version="{version}.0">
          <metadata><meta name="cover" content="cover"/></metadata><manifest>{nav}
          <item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>
          <item id="a" href="text/a.xhtml"/><item id="b" href="text/b.xhtml"/></manifest>
          <spine toc="toc"><itemref idref="a"/><itemref idref="b"/></spine></package>''')
        z.writestr('OPS/cover.png', cover)
        z.writestr('OPS/nav.xhtml', '''<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
        <li><a href="text/a.xhtml">目录一</a></li><li><a href="text/b.xhtml#next">目录二</a></li></ol></nav></body></html>''')
        z.writestr('OPS/toc.ncx', '<ncx><navMap><navPoint><navLabel><text>传统目录</text></navLabel><content src="text/b.xhtml"/></navPoint></navMap></ncx>')
        for key, heading in [('a', '第一章'), ('b', '第二章')]:
            z.writestr('OPS/text/'+key+'.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body><h2 id="next">'+heading+
                       '</h2><p>这是一个可选的段落</p><script>window.unsafe=true</script><img src="https://example.invalid/never"/>'+
                       '<p>章节文字</p>'*24+'<img src="../cover.png"/></body></html>')
    return data.getvalue()


def check(page):
    page.set_default_timeout(6000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda req: errors.append(req.url) if req.url.startswith('http') else None)
    def shot(name):
        if os.getenv('MARGIO_SHOTS'):
            page.screenshot(path=os.path.join(os.environ['MARGIO_SHOTS'],name+'.png'))

    page.set_content('<style>section{break-after:page}body{background:#064746;color:#fff}h1{font-size:42px}</style>'+
                     ''.join(f'<section><h1>Chapter {i}</h1><p>Page {i}</p></section>' for i in range(1,4)))
    pdf = page.pdf(outline=True, tagged=True, print_background=True)
    cover = page.screenshot(clip={'x':0,'y':0,'width':300,'height':400})
    page.goto(PANEL.as_uri())
    page.wait_for_selector('#empty-add')
    page.set_input_files('#file', [
        dict(name=name, mimeType=mime, buffer=data) for name,mime,data in [
            ('测试.epub','application/epub+zip',epub(cover)), ('旧版.epub','application/epub+zip',epub(cover,2)),
            ('书籍.pdf','application/pdf',pdf),('小说.txt','text/plain',('第一章 初见\n'+'行文\n'*60+'第二章 重逢\n'+'正文\n'*60).encode()),
            ('文档.md','text/markdown',('# A\n\n第一段\n\n## B\n\n'+'第二段\n\n'*80).encode()),
            ('损坏.epub','application/epub+zip',b'not epub')]])
    page.wait_for_selector('#dismiss-import')
    print(page.inner_text('#import-panel'))
    page.click('#dismiss-import')
    expect(page.locator('.book-cover img')).to_have_count(3)
    shot('shelf7')
    def read(name):
        page.locator('.book-title',has_text=name).click()
        page.wait_for_selector('#reading-tools')
    def back():
        page.click('#back-library')
        page.wait_for_selector('.book-title')
        page.wait_for_function("document.querySelector('#status').textContent === ''")
    def select(selector):
        page.locator(selector).first.evaluate("""node=>{
            const range=new Range();range.selectNodeContents(node);
            const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
            node.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
        }""")
        page.wait_for_selector('#selection-bar')
    def search(query,n):
        page.click('#find-open')
        page.fill('#find-input',query)
        expect(page.locator('#find-count')).to_have_text('1/'+str(n))
        page.click('#find-next')
        expect(page.locator('#find-count')).to_have_text('2/'+str(n))
        page.wait_for_function("CSS.highlights.get('margio-find')?.size === 1")
        shot('find7')
        page.click('#find-prev')
        expect(page.locator('#find-count')).to_have_text('1/'+str(n))
        page.click('#find-close')
    for name,entry in [('旧版','传统目录'),('小说','第二章'),('文档','B'),('测试','目录二')]:
        read(name)
        page.click('#outline-open')
        page.locator('.jump',has_text=entry).click()
        if name!='文档':
            assert page.locator('main').evaluate('el=>el.scrollTop')>100
        if name!='测试':
            back()
    assert not page.evaluate('!!window.unsafe')
    expect(page.locator('#book-content img')).to_have_count(2)
    search('可选',2)
    page.click('#focus-mode')
    expect(page.locator('html')).to_have_attribute('data-focus','')
    page.mouse.move(22,3)
    expect(page.locator('html')).to_have_attribute('data-reveal','')
    page.keyboard.press('Escape')
    page.click('#marks-open')
    page.click('#bookmark-add')
    expect(page.locator('.record-row')).to_have_count(1)
    page.click('#drawer-close')
    select('.epub-chapter p')
    page.click('#note-add')
    page.fill('#note-body','测试笔记')
    page.click('#editor-submit')
    page.wait_for_function("CSS.highlights.get('margio-note')?.size===1")
    page.reload()
    page.wait_for_function("CSS.highlights.get('margio-note')?.size===1")
    page.click('#marks-open')
    expect(page.locator('.record-row')).to_have_count(2)
    shot('notes7')
    page.locator('.record-row').filter(has_text='测试笔记').get_by_text('编辑').click()
    page.fill('#note-body','修改后的笔记')
    page.click('#editor-submit')
    page.get_by_text('修改后的笔记',exact=False).first.wait_for()
    page.locator('.record-row .jump').first.click()
    select('.epub-chapter p')
    shot('sel7')
    page.click('#ask-open')
    page.select_option('#ask-kind','project')
    page.fill('#note-body','有例子吗？')
    page.click('#editor-submit')
    expect(page.locator('#message-copy')).to_be_visible()
    question = page.input_value('#message-copy')
    assert '当前项目' in question and '有例子吗' in question and '可选的段落' in question and '修改后的笔记' not in question
    page.click('#editor-close')
    page.click('#marks-open')
    page.locator('.record-action',has_text='删除').first.click()
    page.get_by_text('确认删除').click()
    expect(page.locator('.record-row')).to_have_count(1)
    page.click('#drawer-close')
    back()
    read('书籍')
    page.wait_for_selector('.textLayer span')
    page.click('#outline-open')
    page.locator('.jump',has_text='Chapter 2').click()
    search('Chapter',3)
    select('.textLayer span')
    page.click('#highlight-add')
    page.wait_for_function("CSS.highlights.get('margio-note')?.size===1")
    shot('pdf7')
    back()
    page.click('#resume-book')
    page.wait_for_function("CSS.highlights.get('margio-note')?.size===1")
    assert not errors, errors
    print('PASS · EPUB 2/3, covers, outlines, search, focus, bookmarks, notes, question fallback, PDF text')


def check_english(page):
    page.set_default_timeout(5000)
    page.goto(PANEL.as_uri())
    page.wait_for_selector("#empty-add")
    expect(page.locator("#library h1")).to_have_text("My library")
    page.set_input_files("#file",dict(name="测试.md",mimeType="text/markdown",buffer=("# 目录\n\n保存\n\n"*12).encode()))
    page.click("#dismiss-import")
    page.click(".book-title")
    page.wait_for_selector("#reading-tools")
    expect(page.locator("#outline-open")).to_have_attribute("aria-label","Contents")
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    assert page.locator("#toolbar-toggle").bounding_box()["x"]+32 <= 300
    expect(page.locator("#book-content p").first).to_have_text("保存")
    page.click("#outline-open")
    expect(page.locator("#drawer-heading")).to_have_text("Contents")
    expect(page.locator(".jump").first).to_have_text("目录")
    print("PASS · English UI at 300px and untranslated book contents")


if __name__=='__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            check_english(browser.new_page(viewport={"width":300,"height":690},locale="en-US"))
            check(browser.new_page(viewport={'width':360,'height':760},locale='zh-CN'))
        finally:
            browser.close()
