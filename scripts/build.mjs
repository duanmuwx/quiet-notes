import { build } from 'esbuild';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

await mkdir('out', { recursive: true });
await mkdir('dist', { recursive: true });
const extension = await build({ entryPoints: ['src/extension.ts'], outfile: 'out/extension.cjs', bundle: true, platform: 'node', target: 'node20', format: 'cjs', external: ['vscode'], sourcemap: false, metafile: true });
await build({ entryPoints: ['src/webview.ts'], outfile: 'media/reader.js', bundle: true, platform: 'browser', target: 'es2022', format: 'iife', minify: true });
await build({ entryPoints: ['src/preview.ts'], outfile: 'out/preview.js', bundle: true, platform: 'browser', target: 'es2022', format: 'iife', loader: { '.html': 'text' } });
const shell = await readFile('preview/index.html', 'utf8');
const css = await readFile('media/reader.css', 'utf8');
const previewCSS = await readFile('preview/preview.css', 'utf8');
const previewJS = await readFile('out/preview.js', 'utf8');
const readerJS = await readFile('media/reader.js', 'utf8');
const standalone = shell.replace('<link rel="stylesheet" href="/preview/preview.css">', `<style>${previewCSS}</style>`)
  .replace('<link rel="stylesheet" href="/media/reader.css">', `<style>${css}</style>`)
  .replace('<script defer src="/out/preview.js"></script>', '')
  .replace('<script defer src="/media/reader.js"></script>', '')
  .replace('</body>', `<script>${previewJS.replace(/<\/script/gi, '<\\/script')}</script><script>${readerJS.replace(/<\/script/gi, '<\\/script')}</script></body>`);
await writeFile('dist/quiet-notes-preview.html', standalone);
const packages = new Map();
for (const input of Object.keys(extension.metafile.inputs)) {
  if (!input.includes('node_modules/')) continue;
  let directory = dirname(input);
  while (directory !== '.' && directory !== dirname(directory)) {
    try {
      const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
      if (metadata.name && metadata.version) { packages.set(directory, metadata); break; }
    } catch {}
    directory = dirname(directory);
  }
}
const notices = ['Bundled runtime dependencies and license texts. Generated from the exact extension bundle.'];
for (const [directory, metadata] of [...packages].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
  const files = (await readdir(directory)).filter(name => /^(licen[cs]e|copying|notice)(\.|$)/i.test(name));
  notices.push(`\n==== ${metadata.name}@${metadata.version} (${metadata.license ?? 'see license'}) ====\n`);
  if (!files.length) throw new Error(`Missing bundled dependency license: ${metadata.name}`);
  for (const name of files) notices.push(await readFile(join(directory, name), 'utf8'));
}
await writeFile('THIRD_PARTY_NOTICES.txt', notices.join('\n'));
console.log('Built extension, shared reader UI, and standalone preview.');
