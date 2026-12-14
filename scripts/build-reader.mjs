import { build } from "esbuild";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";

const pluginRoot = new URL("../plugins/codex-reader/", import.meta.url);
const resources = {};
for (const [kind, directory, extension] of [
  ["cMapUrl", "cmaps", ".bcmap"],
  ["standardFontDataUrl", "standard_fonts", null],
]) {
  const root = new URL(`../node_modules/pdfjs-dist/${directory}/`, import.meta.url);
  resources[kind] = {};
  for (const name of await readdir(root)) {
    if (extension ? name.endsWith(extension) : /\.(pfb|ttf)$/.test(name)) {
      resources[kind][name] = (await readFile(new URL(name, root))).toString("base64");
    }
  }
}
const app = await build({
  entryPoints: [new URL("src/reader.mjs", pluginRoot).pathname],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  outfile: "reader.js",
  write: false,
  minify: false,
  define: { PDF_RESOURCES: JSON.stringify(resources) },
});
const javascript = app.outputFiles.find((file) => file.path.endsWith(".js")).text;
const css = app.outputFiles.find((file) => file.path.endsWith(".css")).text;
const logo = (await readFile(new URL("assets/margio-original.png", pluginRoot))).toString("base64");
const template = (await readFile(new URL("src/index.html", pluginRoot), "utf8")).replaceAll("__MARGIO_LOGO__", `data:image/png;base64,${logo}`);
const html = template
  .replace("</head>", () => `<style>${css}</style></head>`)
  .replace("</body>", () => `<script type="module">${javascript.replace(/<\/script/gi, "<\\/script")}</script></body>`);
await mkdir(new URL("dist/", pluginRoot), { recursive: true });
await mkdir(new URL("dist/licenses/", pluginRoot), { recursive: true });
for (const [source, target] of [
  ["LICENSE", "pdfjs.txt"],
  ["cmaps/LICENSE", "cmaps.txt"],
  ["standard_fonts/LICENSE_FOXIT", "fonts-foxit.txt"],
  ["standard_fonts/LICENSE_LIBERATION", "fonts-liberation.txt"],
]) {
  await writeFile(new URL(`dist/licenses/${target}`, pluginRoot), await readFile(new URL(`../node_modules/pdfjs-dist/${source}`, import.meta.url)));
}
await writeFile(new URL("dist/licenses/fflate.txt", pluginRoot), await readFile(new URL("src/vendor/fflate-LICENSE.txt", pluginRoot)));
await writeFile(new URL("dist/reader.html", pluginRoot), html);
await build({
  entryPoints: [new URL("src/server.mjs", pluginRoot).pathname],
  outfile: new URL("dist/server.mjs", pluginRoot).pathname,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node24",
  define: { READER_HTML: JSON.stringify(html) },
});
console.log("Built Margio 0.7.1");
