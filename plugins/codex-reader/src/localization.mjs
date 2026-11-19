const english = new Map(Object.entries({
  '返回书架':'Back to library', '＋ 添加':'＋ Add', '设置':'Settings', '收起设置':'Hide settings',
  '背景':'Background', '跟随 Codex':'Follow Codex', '深色':'Dark', '浅色':'Light', '暖纸':'Warm paper',
  '阅读方式':'Reading mode', '连续滚动':'Continuous scroll', '单页翻阅':'Single page',
  'PDF 页面':'PDF pages', '原色':'Original', '夜间（图片会变色）':'Night (changes images)',
  '阅读宽度':'Reading width', '字号':'Font size', 'PDF 缩放':'PDF zoom', '适合宽度':'Fit width',
  '我的书架':'My library', '导入书籍':'Import books', '当前文件导入进度':'Current file import progress',
  '取消导入':'Cancel import', '重试未导入的文件':'Retry failed files', '关闭提示':'Dismiss',
  '这里还没有书':'Your library is empty', '＋ 添加书籍':'＋ Add books', '支持 PDF、TXT、Markdown':'Supports PDF, TXT and Markdown',
  '搜索书名':'Search books', '排序方式':'Sort by', '最近阅读':'Recently read', '书名排序':'Title',
  '全部书籍':'All books', '没有找到相关书籍':'No books found', '书籍正文':'Book content',
  '正在连接…':'Connecting…', '上一页':'Previous page', '下一页':'Next page', 'PDF 页码':'PDF page number',
  '缩小 PDF':'Zoom out', '恢复适合宽度':'Fit to width', '放大 PDF':'Zoom in', '阅读进度':'Reading progress',
  '移除这本书？':'Remove this book?', '将移除书架中的本地副本；你原来的文件不会被删除。PDF 历史页码会保留。':'The local library copy will be removed. Your original file and PDF reading position will be kept.',
  '取消':'Cancel', '移除书籍':'Remove book', '未开始':'Not started', '第':'Page',
  'PDF 已打开 · 阅读位置保存失败':'PDF opened · Could not save reading position', 'PDF 页面加载中…':'Loading PDF page…',
  'PDF 数据不完整':'Incomplete PDF data', '无法读取阅读位置':'Could not load reading position', '无法保存阅读位置':'Could not save reading position',
  '书籍副本不存在':'Book copy not found', '书籍已移除':'Book has been removed', '不支持的操作':'Unsupported operation', '操作失败':'Operation failed',
  '书籍副本不完整':'Incomplete book copy', '已从书架移除':'Removed from library', '正在取消导入…':'Cancelling import…',
  'PDF 已加密':'PDF is encrypted', '格式不支持':'Unsupported format', '文件为空':'File is empty',
  '正在保存到书架…':'Saving to library…', '导入失败':'Import failed', '已取消导入':'Import cancelled', '导入完成':'Import complete',
}));
const rules = [
  [/^PDF · 第 (\d+) \/ (\d+) 页(?: · 阅读位置暂不可用)?$/, (m,a,b) => `PDF · Page ${a} / ${b}${m.includes('暂不可用') ? ' · Reading position unavailable' : ''}`],
  [/^PDF 第 (\d+) 页显示失败 · (.*)$/, (_m,n,e) => `Could not display PDF page ${n} · ${translate(e)}`],
  [/^PDF 第 (\d+) 页$/, (_m,n) => `PDF page ${n}`],
  [/^\/ (\d+) 页$/, (_m,n) => `/ ${n}`],
  [/^阅读 (.+)$/, (_m,n) => `Read ${n}`], [/^移除 (.+)$/, (_m,n) => `Remove ${n}`],
  [/^“(.+)”将从书架中移除。$/, (_m,n) => `“${n}” will be removed from your library.`],
  [/^正在打开 (.+)…$/, (_m,n) => `Opening ${n}…`],
  [/^已打开 · (.+)$/, (_m,n) => `Opened · ${n}`],
  [/^正在检查文件（(\d+\/\d+)）$/, (_m,n) => `Checking file (${n})`],
  [/^正在导入（(\d+\/\d+)） (\d+)%$/, (_m,n,p) => `Importing (${n}) ${p}%`],
  [/^已添加 (\d+) 本$/, (_m,n) => `Added ${n}`], [/^(\d+) 本已在书架$/, (_m,n) => `${n} already in library`], [/^(\d+) 本导入失败$/, (_m,n) => `${n} failed`],
  [/^(.+?)：(.*)$/, (_m,n,e) => `${n}: ${translate(e)}`],
  [/^(PDF 显示失败|PDF 读取失败|阅读进度保存失败|设置保存失败|打开失败|书架读取失败|移除失败|面板连接失败) · (.*)$/, (_m,k,e) => `${({'PDF 显示失败':'PDF display failed','PDF 读取失败':'PDF read failed','阅读进度保存失败':'Could not save reading progress','设置保存失败':'Could not save settings','打开失败':'Could not open book','书架读取失败':'Could not load library','移除失败':'Could not remove book','面板连接失败':'Could not connect'})[k]} · ${translate(e)}`],
  [/^PDF 无法读取（(.*)）$/, (_m,e) => `Cannot read PDF (${e})`],
];
export function translate(value) {
  if (english.has(value)) return english.get(value);
  if (/^(导入完成|已取消导入) · /.test(value)) return value.split(' · ').map(translate).join(' · ');
  for (const [pattern, render] of rules) { const match = value.match(pattern); if (match) return render(...match); }
  return value;
}

// Keep originals so host language changes never translate user-provided book content.
export function createLocalization(doc, fallbackLocale) {
  let language = 'zh';
  const originals = new WeakMap();
  const excluded = (node) => node.parentElement?.closest('#book-content, #book-title, #current-book, .book-cover, .book-title, #import-file, script, style');
  function textNode(node) {
    if (excluded(node)) return;
    const current = node.nodeValue;
    const previous = originals.get(node);
    const original = previous && current === previous.rendered ? previous.original : current;
    const match = original.match(/^(\s*)([\s\S]*?)(\s*)$/);
    const rendered = language === 'en' ? match[1] + translate(match[2]) + match[3] : original;
    originals.set(node, { original, rendered });
    if (current !== rendered) node.nodeValue = rendered;
  }
  function attribute(node, name) {
    const key = `_${name}`;
    const current = node.getAttribute(name);
    const previous = originals.get(node) || {};
    const prior = previous[key];
    const original = prior && current === prior.rendered ? prior.original : current;
    const rendered = language === 'en' ? translate(original) : original;
    previous[key] = { original, rendered }; originals.set(node, previous);
    if (current !== rendered) node.setAttribute(name, rendered);
  }
  function walk(node) {
    if (node.nodeType === 3) return textNode(node);
    if (node.nodeType !== 1) return;
    for (const name of ['aria-label', 'placeholder', 'title']) if (node.hasAttribute(name) && !(name === 'title' && node.matches('.book-title'))) attribute(node, name);
    if (node.matches('#book-content, #book-title, #current-book, .book-cover, .book-title, #import-file, script, style')) return;
    for (const child of node.childNodes) walk(child);
  }
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') textNode(record.target);
      else if (record.type === 'attributes') attribute(record.target, record.attributeName);
      else for (const node of record.addedNodes) walk(node);
    }
  });
  observer.observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'placeholder', 'title'] });
  return (locale) => {
    language = (locale || fallbackLocale || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
    doc.documentElement.lang = language;
    walk(doc.body);
  };
}
