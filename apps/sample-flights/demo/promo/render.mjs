// Renders promo.html frame by frame into demo-out/frontdoor-promo.mp4 (1920x1080, 30fps).
// Needs the footage from `pnpm demo:record` in demo-out/ and ffmpeg on PATH.
// Usage (from apps/sample-flights): pnpm demo:promo
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(here, '..', '..', '..', '..', 'demo-out');
const FRAMES = join(OUT, 'promo-frames');
const FPS = 30;

for (const f of ['scraping.webm', 'frontdoor.webm', 'approval.png']) {
  if (!existsSync(join(OUT, f))) throw new Error(`missing demo-out/${f}: run pnpm demo:record first`);
}
const allow = existsSync(join(OUT, 'approval.json')) ? JSON.parse(readFileSync(join(OUT, 'approval.json'), 'utf8')) : null;

rmSync(FRAMES, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.goto(pathToFileURL(join(here, 'promo.html')).href + '?render=1');
if (allow) await page.evaluate((a) => { window.ALLOW = a; }, allow);
await page.evaluate(() => window.ready);
const duration = await page.evaluate(() => window.DURATION);
const total = Math.round(duration * FPS);

for (let i = 0; i < total; i++) {
  await page.evaluate((t) => window.seek(t), i / FPS);
  await page.screenshot({ path: join(FRAMES, `${String(i).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 92 });
  if (i % 150 === 0) console.log(`frame ${i}/${total}`);
}
await browser.close();

const mp4 = join(OUT, 'frontdoor-promo.mp4');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(FRAMES, '%05d.jpg'),
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4]);
console.log(`wrote ${mp4}`);

const gif = join(OUT, 'frontdoor-promo.gif');
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error', '-i', mp4,
  '-vf', 'fps=12,scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer',
  gif,
]);
console.log(`wrote ${gif}`);
