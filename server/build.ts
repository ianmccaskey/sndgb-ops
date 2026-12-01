/**
 * Builds the Neon Function bundle: server/dist/index.mjs (one ESM file for
 * Node 24, the import engine, the app's SQL actions and pg inside), and
 * server/dist/sndgbimport.zip holding it as index.mjs, the archive the Neon
 * deploy endpoint takes. Run from the repo root: `bun server/build.ts`.
 *
 * Before bundling it compiles every action the server runs (server/sql.ts
 * compileAction), so an action the server could not run the way UI Bakery
 * does fails the build, not a scheduled look.
 */
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { zipSync } from './zip';
import { compileAction } from './sql';
import { SERVER_ACTIONS } from './pass';

const here = import.meta.dir;
const dist = join(here, 'dist');

for (const fn of SERVER_ACTIONS) compileAction(fn);

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const out = await Bun.build({
  entrypoints: [join(here, 'index.ts')],
  outdir: dist,
  naming: 'index.mjs',
  target: 'node',
  format: 'esm',
  minify: true,
  sourcemap: 'none',
  // pg's optional native binding and its Cloudflare socket shim are never used on Node
  external: ['pg-native', 'cloudflare:sockets'],
  // pg is CommonJS and require()s Node built-ins; give the ESM bundle a require
  banner: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);",
});
if (!out.success) {
  for (const m of out.logs) console.error(m);
  process.exit(1);
}
const bundle = readFileSync(join(dist, 'index.mjs'));
writeFileSync(join(dist, 'sndgbimport.zip'), zipSync([{ name: 'index.mjs', data: bundle }]));
console.log(`server/dist/index.mjs ${(bundle.length / 1024).toFixed(1)} KiB; server/dist/sndgbimport.zip written (${SERVER_ACTIONS.length} actions checked)`);
