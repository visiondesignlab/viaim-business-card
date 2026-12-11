import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const output = 'dist/pages/manual';
await mkdir(output + '/vendor', { recursive: true });
await Promise.all([
  cp('pages/entry.html', 'dist/pages/index.html'),
  cp('public/assets', output + '/assets', { recursive: true }),
  ...['cards-ui.css', 'style.css', 'cards-ui.LICENSE'].map(file => cp('public/' + file, output + '/' + file)),
  cp('node_modules/jsqr/dist/jsQR.js', output + '/vendor/jsqr.js'),
  build({
    entryPoints: ['pages/main.js'], outfile: output + '/generated/app.js', bundle: true,
    format: 'esm', minify: true, loader: { '.html': 'text' }, define: { 'process.env.NODE_ENV': '"production"' }
  })
]);
const template = await readFile('public/index.html', 'utf8');
await writeFile(output + '/index.html', template.replaceAll('src="/', 'src="./').replaceAll('href="/', 'href="./'));
