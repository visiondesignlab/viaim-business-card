import { build } from 'esbuild';
import { readFile, readdir } from 'node:fs/promises';
const client = await build({
  entryPoints: ['public/main.js'],
  bundle: true,
  format: 'esm',
  minify: true,
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' }
});
const assets = { '/generated/app.js': { type: 'text/javascript', text: client.outputFiles[0].text } };
async function include(path, file, type) {
  assets[path] = { type, text: await readFile(file, 'utf8') };
}
await include('/vendor/jsqr.js', 'node_modules/jsqr/dist/jsQR.js', 'text/javascript');
for (const file of ['style.css', 'cards-ui.css', 'index.html', 'cards-ui.LICENSE']) {
  const type = file.endsWith('.css')
    ? 'text/css'
    : file.endsWith('.html')
      ? 'text/html; charset=utf-8'
      : 'text/plain';
  await include('/' + file, 'public/' + file, type);
}
for (const name of await readdir('public/assets'))
  if (name.endsWith('.svg')) await include('/assets/' + name, 'public/assets/' + name, 'image/svg+xml');
await build({
  entryPoints: ['cloud/worker.js'],
  outfile: 'dist/worker/index.mjs',
  format: 'esm',
  bundle: true,
  platform: 'browser',
  minify: true,
  external: ['node:*'],
  plugins: [
    {
      name: 'card-assets',
      setup(b) {
        b.onResolve({ filter: /^card:assets$/ }, () => ({ path: 'assets', namespace: 'card' }));
        b.onLoad({ filter: /.*/, namespace: 'card' }, () => ({
          contents: JSON.stringify(assets),
          loader: 'json'
        }));
      }
    }
  ]
});
