// Collect licenses for JavaScript and CSS that esbuild includes in the distribution.
import { build } from 'esbuild';
import { readFile, readdir, realpath, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve, relative } from 'node:path';

const root = resolve('.');
const options = { bundle: true, metafile: true, write: false, logLevel: 'silent' };
const browser = await build({ ...options, entryPoints: ['plugins/codex-reader/src/reader.mjs'], platform: 'browser', outfile: 'notices.js', format: 'esm', target: 'es2022', define: { PDF_RESOURCES: '{}' } });
const server = await build({ ...options, entryPoints: ['plugins/codex-reader/src/server.mjs'], platform: 'node', format: 'esm', target: 'node24', define: { READER_HTML: '""' } });
const packages = new Map();
for (const input of new Set([...Object.keys(browser.metafile.inputs), ...Object.keys(server.metafile.inputs)])) {
  if (!input.includes('node_modules/')) continue;
  let dir = dirname(await realpath(resolve(input)));
  while (dir.includes('node_modules')) {
    try {
      const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
      if (manifest.name && manifest.version) { packages.set(`${manifest.name}@${manifest.version}`, { dir, manifest }); break; }
    } catch (err) { if (err.code !== 'ENOENT') throw err; }
    dir = dirname(dir);
  }
}
const output = ['# Third-party notices', '', 'The following packages are included in the generated Margio distribution. Their license texts follow. PDF.js also distributes CMaps and fonts; their notices are in plugins/codex-reader/dist/licenses/.', ''];
for (const [key, {dir, manifest}] of [...packages].sort(([a],[b]) => a.localeCompare(b))) {
  const files = (await readdir(dir)).filter(name => /^(license|licence|notice|copying)(\..*)?$/i.test(name));
  output.push(`## ${key}`, '', `License: ${typeof manifest.license === 'string' ? manifest.license : JSON.stringify(manifest.license || 'unspecified')}`, '');
  if (!files.length) throw new Error(`No license file found for ${key} (${relative(root, dir)})`);
  for (const file of files) output.push(`### ${file}`, '', '```text', (await readFile(join(dir, file), 'utf8')).trim(), '```', '');
}
await writeFile('THIRD_PARTY_NOTICES.md', output.join('\n'));
console.log(`Collected notices for ${packages.size} bundled packages.`);
