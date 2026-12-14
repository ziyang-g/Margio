import { unzipSync } from "./vendor/fflate-0.8.2.mjs";

// Resolve references inside the archive only. No document from the book is attached to the DOM.
function resolvePath(base, href) {
  if (!href || /^[a-z]+:|^\/\//i.test(href)) return "";
  const url = new URL(href, "https://book.invalid/" + base);
  if (url.hostname !== "book.invalid") return "";
  return decodeURIComponent(url.pathname.slice(1) + url.hash);
}
const images = { "image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true };
const allowed = new Set("p div section article aside blockquote h1 h2 h3 h4 h5 h6 pre code b i em strong small span sup sub ruby rt rp br hr ul ol li dl dt dd figure figcaption table thead tbody tr td th a".split(" "));
const all = (node, name) => [...node.getElementsByTagNameNS("*", name)];
const prop = (node, name) => (node.getAttribute("properties") || "").split(/\s+/).includes(name);
const text = node => node?.textContent.replace(/\s+/g, " ").trim() || "";

export function parseEpub(bytes) {
  if (bytes.length > 128 * 1024 ** 2) throw Error("EPUB 超过 128 MB");
  let total = 0, count = 0;
  const files = unzipSync(bytes, { filter({name, size, originalSize}) {
    total += Math.max(size, originalSize);
    if (++count > 12000 || total > 256 * 1024 ** 2 || originalSize > 40 * 1024 ** 2)
      throw Error("EPUB 解压内容过大");
    return name !== "__proto__" && !name.endsWith("/");
  }});
  const xml = path => {
    if (!Object.hasOwn(files, path)) throw Error("EPUB 缺少文件 " + path);
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(files[path])
      .replace(/&nbsp;/g, "&#160;"), "application/xml");
    if (doc.querySelector("parsererror")) throw Error("EPUB 章节无法解析 " + path);
    return doc;
  };
  const opf = all(xml("META-INF/container.xml"), "rootfile")[0]?.getAttribute("full-path");
  const pkg = xml(opf);
  const entries = new Map(), media = new Map();
  for (const node of all(pkg, "item")) {
    const path = resolvePath(opf, node.getAttribute("href"));
    entries.set(node.id, { path, node });
    media.set(path, node.getAttribute("media-type"));
  }
  const spine = all(pkg, "itemref").map(n => entries.get(n.getAttribute("idref"))?.path).filter(Boolean);
  if (!spine.length) throw Error("EPUB 缺少阅读顺序");
  if (files["META-INF/encryption.xml"]) {
    const encrypted = all(xml("META-INF/encryption.xml"), "CipherReference");
    if (encrypted.some(n => spine.includes(resolvePath("", n.getAttribute("URI")))))
      throw Error("不支持加密 EPUB");
  }
  const items = [...entries.values()];
  const coverId = all(pkg, "meta").find(n => n.getAttribute("name") === "cover")?.getAttribute("content");
  let cover = items.find(x => prop(x.node, "cover-image"))?.path || entries.get(coverId)?.path;
  const urls = new Map();
  function imageUrl(path) {
    const type = media.get(path);
    if (!Object.hasOwn(images, type) || !Object.hasOwn(files, path)) return "";
    if (!urls.has(path)) urls.set(path, URL.createObjectURL(new Blob([files[path]], {type})));
    return urls.get(path);
  }
  const dispose = () => { for (const url of urls.values()) URL.revokeObjectURL(url); urls.clear(); };
  const fragment = document.createDocumentFragment(), anchors = new Map(), fallback = [];
  function copy(node, parent, path) {
    if (node.nodeType === 3) { parent.append(node.data); return; }
    if (node.nodeType !== 1) return;
    const tag = node.localName.toLowerCase();
    if (["script","style","iframe","object","form","audio","video","link","template"].includes(tag)) return;
    if (tag === "img" || tag === "image") {
      const file = resolvePath(path, node.getAttribute("src") || node.getAttribute("href") || node.getAttribute("xlink:href"));
      const url = imageUrl(file);
      if (!url) return;
      if (!cover && path === spine[0]) cover = file;
      const img = new Image();
      img.alt = node.getAttribute("alt") || "";
      img.src = url;
      parent.append(img);
      return;
    }
    const target = document.createElement(allowed.has(tag) ? tag : "span");
    if (node.id) anchors.set(path + "#" + node.id, target);
    if (tag === "a") {
      const ref = resolvePath(path, node.getAttribute("href"));
      if (ref) {
        target.href = "#";
        target.addEventListener("click", e => { e.preventDefault(); anchors.get(ref)?.scrollIntoView(); });
      }
    }
    for (const child of node.childNodes) copy(child, target, path);
    parent.append(target);
  }
  try {
    for (const path of spine) {
      const body = all(xml(path), "body")[0];
      if (!body) throw Error("EPUB 章节缺少正文 " + path);
      const chapter = document.createElement("section");
      chapter.className = "epub-chapter";
      anchors.set(path, chapter);
      for (const child of body.childNodes) copy(child, chapter, path);
      fragment.append(chapter);
      const heads = [...chapter.querySelectorAll("h1,h2,h3,h4,h5,h6")];
      if (!heads.length) fallback.push({ label: path.split("/").pop().replace(/\.[^.]*$/, ""), target:chapter });
      for (const heading of heads) fallback.push({ label:text(heading), target:heading, depth:Number(heading.tagName[1])-1 });
    }
    const outline = [];
    const nav = items.find(x => prop(x.node, "nav"))?.path;
    const ncx = entries.get(all(pkg, "spine")[0]?.getAttribute("toc"))?.path ||
      items.find(x => media.get(x.path) === "application/x-dtbncx+xml")?.path;
    function add(base, href, label, depth) {
      const ref = resolvePath(base, href);
      const target = anchors.get(ref) || anchors.get(ref.split("#")[0]);
      if (target && label) outline.push({ target, label, depth });
    }
    try {
      if (nav) {
        const navs = all(xml(nav), "nav");
        const toc = navs.find(n => n.getAttribute("epub:type") === "toc" || n.getAttribute("role") === "doc-toc") || navs[0];
        if (toc) for (const a of all(toc, "a")) add(nav, a.getAttribute("href"), text(a), a.closest("li")?.parentElement.closest("li") ? 1 : 0);
      }
      if (!outline.length && ncx) for (const point of all(xml(ncx), "navPoint"))
        add(ncx, all(point,"content")[0]?.getAttribute("src"), text(all(point,"navLabel")[0]), point.parentNode.localName === "navPoint" ? 1 : 0);
    } catch { /* A malformed optional TOC should not prevent reading the spine. */ }
    return { fragment, outline:outline.length ? outline : fallback, cover:imageUrl(cover), dispose };
  } catch (error) { dispose(); throw error; }
}
