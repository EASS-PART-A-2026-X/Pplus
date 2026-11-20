// Copies the product photos from the current site (plast-plus.com) into public/images,
// so the new site stops depending on the old one. Run once: `npm run images`.
// Until it runs, src/lib/images.ts falls back to the photos' current addresses.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { cdn, files } = JSON.parse(await readFile(join(root, 'src/content/images.json'), 'utf8'));
const base = process.env.IMAGES_BASE ?? cdn;
const out = join(root, 'public/images');
await mkdir(out, { recursive: true });

let failed = 0;
for (const [local, remote] of Object.entries(files)) {
  try {
    const res = await fetch(base + encodeURIComponent(remote));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get('content-type') ?? '';
    if (!type.startsWith('image/')) throw new Error(`not an image (${type})`);
    await writeFile(join(out, local), Buffer.from(await res.arrayBuffer()));
    console.log(`saved  public/images/${local}`);
  } catch (err) {
    failed++;
    console.error(`FAILED ${local}: ${err.message}`);
  }
}
process.exit(failed ? 1 : 0);
