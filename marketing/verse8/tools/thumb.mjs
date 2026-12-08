// Verse8 1:1 thumbnail for Drift Kart: the game's own wordmark and its Korean title over key art.
//
//   GAME=<game folder> WORK=<dir with logo-trim.png> OUT=<dir> node thumb.mjs <keyart 2880x1620 jpg> [focusX,focusY]
//
// Key art comes from crazygames-assets/tools/capture-v2.mjs hero; the wordmark from logo.mjs run
// against the default edition's dev server (`npx vite --port 4941`, BASE=http://localhost:4941).
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const GAME = process.env.GAME || '/Users/hytae/Downloads/Drift Dash GP';
const { launch } = await import(pathToFileURL(`${GAME}/tools/marketing/lib.mjs`).href);
const { WORK, OUT } = process.env;
const [KEY, FOCUS = '0.5,0.53'] = process.argv.slice(2);
const [fx, fy] = FOCUS.split(',').map(Number);
mkdirSync(OUT, { recursive: true });
const SRC = { w: 2880, h: 1620 };
const b64 = (f, type) => `data:${type};base64,${readFileSync(f).toString('base64')}`;
const key = b64(KEY, 'image/jpeg');
const logo = b64(`${WORK}/logo-trim.png`, 'image/png');
const font = b64(`${GAME}/src/assets/fonts/black-han-sans.woff2`, 'font/woff2');
// The Korean face is a Hangul subset: the Latin "GP" is set in the game's display face.
const anton = b64(`${GAME}/src/assets/fonts/anton.woff2`, 'font/woff2');
// Which name goes on it. Defaults are Drift Kart (both editions since 2026-11-23); for another name pass
// NAME (file stem), KO_HTML (the Korean title; <b> = Latin in the display face, <i> = yellow Hangul),
// LOGO_W and KO_TOP (px, for a wordmark of another shape).
const NAME = process.env.NAME || 'drift-kart';
const KO_HTML = process.env.KO_HTML || '드리프트 <i>카트</i>';
const LOGO_W = Number(process.env.LOGO_W || 800);
const KO_TOP = Number(process.env.KO_TOP || 282);
const S = 1080;
const zoom = 1.15, at = [0.42, 0.65];
const fit = (S / SRC.h) * zoom;
const bw = SRC.w * fit, bh = SRC.h * fit;
const clamp = (v, lo) => Math.min(0, Math.max(lo, v));
const bx = clamp(at[0] * S - fx * bw, S - bw);
const by = clamp(at[1] * S - fy * bh, S - bh);
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  @font-face { font-family: 'BHS'; src: url(${font}) format('woff2'); }
  @font-face { font-family: 'Anton'; src: url(${anton}) format('woff2'); }
  * { margin: 0; box-sizing: border-box; }
  html, body { width: ${S}px; height: ${S}px; overflow: hidden; background: #111; }
  .bg { position: absolute; left: ${bx}px; top: ${by}px; width: ${bw}px; height: ${bh}px; filter: saturate(1.12) contrast(1.04); }
  .scrim { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(10,8,20,.84) 0%, rgba(10,8,20,.6) 22%, rgba(10,8,20,0) 44%); }
  .logo { position: absolute; left: 50%; transform: translateX(-50%); top: 44px; width: ${LOGO_W}px; height: auto;
          filter: drop-shadow(0 6px 0 rgba(0,0,0,.55)) drop-shadow(0 14px 26px rgba(0,0,0,.55)); }
  .ko { position: absolute; left: 0; right: 0; top: ${KO_TOP}px; text-align: center; font: 74px/1 'BHS', sans-serif; color: #fff;
        letter-spacing: 6px; text-shadow: 0 5px 0 rgba(0,0,0,.6), 0 10px 22px rgba(0,0,0,.6); }
  .ko b { font: italic 78px/1 'Anton', Impact, sans-serif; color: #ffd400; letter-spacing: 3px; vertical-align: -2px; }
  .ko i { font-style: normal; color: #ffd400; }
</style></head><body>
  <img class="bg" src="${key}"><div class="scrim"></div><img class="logo" src="${logo}">
  <div class="ko">${KO_HTML}</div>
</body></html>`;
const browser = await launch();
try {
  for (const [size, dpr] of [[1080, 1], [1024, 1024 / 1080]]) {
    const ctx = await browser.newContext({ viewport: { width: S, height: S }, deviceScaleFactor: dpr });
    const page = await ctx.newPage();
    await page.setContent(html);
    await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
    await page.evaluate(() => document.fonts.ready);
    const file = `${OUT}/${NAME}_thumbnail_ko-en_${size}x${size}.png`;
    writeFileSync(file, await page.screenshot({ type: 'png' }));
    console.log('wrote', file);
    await ctx.close();
  }
} finally {
  await browser.close();
}
