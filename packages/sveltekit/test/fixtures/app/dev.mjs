// Edits a page while the dev server runs, and prints what the server renders before and after.
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'vite';

const server = await createServer({ server: { port: 0 } });
await server.listen();
const get = async (path) => (await fetch(new URL(path, server.resolvedUrls.local[0]))).text();
const client = async (path) => (await server.transformRequest(path)).code;
const before = await get('/');
const file = 'src/routes/+page.svelte';
await client(`/${file}`);
await writeFile(file, (await readFile(file, 'utf8')).replace('<main>', '<main>\n  <h1>Groceries</h1>'));
let after = '';
for (let i = 0; i < 100 && !after.includes('Groceries'); i++) {
  await new Promise((r) => setTimeout(r, 100));
  after = await get('/');
}
console.log(JSON.stringify({ before, after, client: await client(`/${file}`), manifest: JSON.parse(await get('/.well-known/frontdoor/manifest.json')) }));
await server.close();
process.exit(0);
