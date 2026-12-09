// Builds the static site into dist/: bundles the app and service worker with esbuild,
// copies assets and fonts, and stamps a content hash into the HTML and the service worker.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const out = join(root, 'dist');

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'assets', 'fonts'), { recursive: true });

const common = { bundle: true, minify: true, format: 'esm', target: ['es2020', 'safari15'], legalComments: 'none', logLevel: 'warning' };
await build({ ...common, entryPoints: [join(src, 'app', 'main.js')], outfile: join(out, 'app.js') });
await build({ ...common, format: 'iife', entryPoints: [join(src, 'sw.js')], outfile: join(out, 'sw.js') });
await build({ entryPoints: [join(src, 'styles.css')], outfile: join(out, 'styles.css'), bundle: true, minify: true, logLevel: 'warning', external: ['/assets/*'] });

const hash = createHash('sha256')
  .update(readFileSync(join(out, 'app.js')))
  .update(readFileSync(join(out, 'styles.css')))
  .update(readFileSync(join(out, 'sw.js')))
  .digest('hex')
  .slice(0, 10);

const html = readFileSync(join(src, 'index.html'), 'utf8').replaceAll('{{V}}', hash);
writeFileSync(join(out, 'index.html'), html);
writeFileSync(join(out, 'sw.js'), readFileSync(join(out, 'sw.js'), 'utf8').replaceAll('__BUILD__', hash));

for (const f of ['manifest.webmanifest', '_headers', '_routes.json', 'robots.txt']) {
  if (existsSync(join(src, f))) cpSync(join(src, f), join(out, f));
}
if (existsSync(join(src, 'assets'))) cpSync(join(src, 'assets'), join(out, 'assets'), { recursive: true });

const fontDir = join(root, 'node_modules', '@fontsource', 'atkinson-hyperlegible-next', 'files');
for (const w of [400, 600, 700]) {
  const name = `atkinson-hyperlegible-next-latin-${w}-normal.woff2`;
  cpSync(join(fontDir, name), join(out, 'assets', 'fonts', name));
}
cpSync(join(fontDir, '..', 'LICENSE'), join(out, 'assets', 'fonts', 'OFL.txt'));

const files = readdirSync(out, { recursive: true }).filter((f) => !String(f).startsWith('.'));
console.log(`built ${hash}: ${files.length} files in dist/`);
