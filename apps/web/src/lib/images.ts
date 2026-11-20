import fs from 'node:fs';
import path from 'node:path';
import manifest from '../content/images.json';

/**
 * The photos are the business's own, taken from its current site. Once `npm run images`
 * has copied them into public/images they are served locally; until then each one is
 * loaded from where it lives today. Server-only (reads the filesystem).
 */
export type ImageKey = keyof typeof manifest.files;

export function image(key: ImageKey): string {
  if (fs.existsSync(path.join(process.cwd(), 'public/images', key))) return `/images/${key}`;
  return manifest.cdn + encodeURIComponent(manifest.files[key]);
}
