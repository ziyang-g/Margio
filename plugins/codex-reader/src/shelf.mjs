export async function pdfCover(pdf) {
  const page = await pdf.getPage(1);
  const base = page.getViewport({scale:1});
  const viewport = page.getViewport({scale:Math.min(200/base.width,300/base.height)});
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  await page.render({canvas, viewport}).promise;
  return canvas.toDataURL("image/jpeg", .82);
}

export async function epubCover(url) {
  if (!url) return null;
  const image = new Image();
  image.src = url;
  await image.decode();
  const scale = Math.min(200/image.width,300/image.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width*scale));
  canvas.height = Math.max(1, Math.round(image.height*scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  return canvas.toDataURL("image/jpeg", .82);
}

export function installShelf(rpc, open, getBooks, generateCover) {
  const cache = new Map();
  const resume = document.querySelector("#resume-book");
  const notice = document.querySelector("#task-notice");
  const taskRead = document.querySelector("#task-read");
  const last = () => getBooks().reduce((prev, book) => book.lastReadAt > (prev?.lastReadAt || 0) ? book : prev, null);
  function update(query) {
    const recent = last();
    resume.hidden = !recent || !!query;
    if (recent) {
      resume.querySelector("strong").textContent = recent.name.replace(/\.[^.]+$/, "");
      resume.querySelector(".resume-progress").textContent = Math.round(recent.progress*100) + "%";
      resume.onclick = () => open(recent);
    }
  }
  async function store(id, image) {
    if (!image) return;
    cache.set(id,image);
    await rpc("reader_set_cover",{id,image}).catch(() => {});
  }
  let queue = Promise.resolve();
  const observed = new WeakMap();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const button = entry.target, book = observed.get(button);
      observer.unobserve(button);
      queue = queue.then(() => load(book, button)).catch(() => {});
    }
  }, { root:document.querySelector("#library"), rootMargin:"160px" });
  function show(book, button) {
    if (!["pdf","epub"].includes(book.format)) return;
    observed.set(button, book);
    observer.observe(button);
  }
  async function load(book, button) {
    if (!button.isConnected || document.querySelector("#library").hidden) return;
    if (!["epub","pdf"].includes(book.format)) return;
    try {
      if (!cache.has(book.id)) {
        const {image} = await rpc("reader_cover",{id:book.id});
        if (image) cache.set(book.id,image);
        else if (!cache.has(book.id)) {
          const generated = await generateCover(book);
          if (generated) await store(book.id,generated);
        }
      }
      const url = cache.get(book.id);
      if (!url || !button.isConnected) return;
      const img = new Image(); img.alt = ""; img.src = url;
      button.replaceChildren(img);
    } catch { /* Preserve the title cover. */ }
  }
  let lastEvent, timer, stopped = false;
  const started = Date.now();
  async function poll() {
    if (stopped || window.parent === window) return;
    try {
      if (document.hidden) return;
      const result = await rpc("reader_task", {});
      if (!result.available || result.at === lastEvent) return;
      const first = !lastEvent;
      lastEvent = result.at;
      clearTimeout(timer);
      notice.hidden = true;
      if (!result.running && first && result.at < started) return;
      if (result.running && (!document.querySelector("#reading-area").hidden || !last())) return;
      notice.querySelector("span").textContent = result.running ? "Codex 正在处理任务" : "Codex 本轮已结束";
      taskRead.hidden = !result.running;
      notice.hidden = false;
      if (!result.running) timer = setTimeout(() => notice.hidden = true, 8000);
    } catch { /* Unsupported hosts can still read locally. */ }
    finally { if (!stopped) setTimeout(poll, 4000); }
  }
  taskRead.onclick = () => {
    notice.hidden = true;
    if (last() && document.querySelector("#reading-area").hidden) open(last());
  };
  document.querySelector("#task-close").onclick = () => notice.hidden = true;
  return {update, store, show, clearVisible:() => observer.disconnect(), has:id => !!cache.get(id), poll,
    reading:() => { if (!taskRead.hidden) notice.hidden = true; },
    stop:() => { stopped = true; clearTimeout(timer); }};
}
