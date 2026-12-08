// CrazyGames covers and preview videos for Drift Kart: capture stage.
//
//   (game folder)  npx vite --mode crazygames --port 4942 --strictPort &     # dev server, CrazyGames edition
//   WORK=<dir> node capture.mjs race "Neon Nexus" [seconds] [skipSeconds]
//   WORK=<dir> node capture.mjs hero "Coral Coast" [seconds] [skipSeconds]
//
// race → $WORK/race/<slug>/f0000.jpg … (2880×1620, HUD hidden, one per 1/30 s) plus scores.json
//        (what the camera saw in each frame). One capture feeds both videos: landscape is the frame
//        scaled to 1920×1080, portrait is its centre 1080×1620.
// hero → $WORK/hero/<slug>/*.png: the same race, but whenever the player kart is drifting or
//        boosting, the standing frame is re-shot from a low camera near the kart (cover art, not a
//        screenshot of the chase view).
//
// The dev autopilot (`?auto=1`) drives the player. The save is an old one so all 16 circuits are open.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const GAME = process.env.GAME || '/Users/hytae/Downloads/Drift Dash GP';
process.env.BASE = process.env.BASE || 'http://localhost:4942';
const { BASE, launch, takeControlOfTime, attachActionLog, sampleAction, hideChrome, sleep } = await import(pathToFileURL(`${GAME}/tools/marketing/lib.mjs`).href);

const [MODE = 'race', TRACK = 'Coral Coast', SECONDS = '20', SKIP = '6'] = process.argv.slice(2);
const RACER = process.env.RACER || 'Zippy Nova';
const WORK = process.env.WORK;
if (!WORK) throw new Error('set WORK');
const FPS = 30;
const STEP = 1000 / FPS;
const slug = TRACK.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const OUT = `${WORK}/${MODE}/${slug}`;
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// Camera placements relative to the player kart: forward / right / up in metres, look-at height,
// vertical field of view.
const CAMERAS = {
  front: { f: 5.2, r: 2.6, u: 1.15, look: 0.55, fov: 42 },
  low: { f: 4.2, r: 3.4, u: 0.55, look: 0.7, fov: 50 },
  rear: { f: -4.6, r: 2.2, u: 1.3, look: 0.6, fov: 48 },
  // Close-ups for cover art: the kart fills a third of the frame, rivals behind it.
  c1: { f: 3.4, r: 1.5, u: 0.75, look: 0.5, fov: 40 },
  c2: { f: 3.0, r: 2.2, u: 0.42, look: 0.62, fov: 46 },
  c3: { f: 4.2, r: 0.9, u: 0.95, look: 0.5, fov: 34 },
  // Drift key art: low three-quarter front on the outside of the slide, tilted into the corner.
  d1: { f: 3.6, r: 2.0, u: 0.55, look: 0.55, fov: 44, roll: 0.14, lead: 0.9 },
  d2: { f: 2.9, r: 2.6, u: 0.38, look: 0.6, fov: 50, roll: 0.2, lead: 0.6 },
  d3: { f: 4.4, r: 1.3, u: 0.8, look: 0.5, fov: 36, roll: 0.1, lead: 1.2 },
  d4: { f: 2.4, r: 3.0, u: 0.7, look: 0.55, fov: 48, roll: 0.16, lead: 0.3 },
  r1: { f: -4.4, r: 1.9, u: 1.0, look: 0.6, fov: 50, roll: 0.1 },
  r2: { f: -3.4, r: 2.6, u: 0.6, look: 0.7, fov: 54, roll: 0.16 },
  e1: { f: 3.0, r: 1.6, u: 0.6, look: 0.5, fov: 42, roll: 0.12 },
  e2: { f: 2.6, r: 2.2, u: 0.4, look: 0.6, fov: 48, roll: 0.18 },
};

function placeCamera(cam) {
  const g = window.__tkr.game;
  const r = window.__tkr.getRace();
  const me = r.karts.find((k) => k.state.isPlayer);
  const s = me.state;
  const c = g.camera;
  if (!window.__camSave) window.__camSave = { p: c.position.clone(), q: c.quaternion.clone(), fov: c.fov };
  const fx = -Math.sin(s.heading), fz = -Math.cos(s.heading);
  const rx = -fz, rz = fx;
  const side = cam.side ?? 1;
  c.position.set(s.position.x + fx * cam.f + rx * cam.r * side, s.position.y + cam.u, s.position.z + fz * cam.f + rz * cam.r * side);
  c.fov = cam.fov;
  c.updateProjectionMatrix();
  const lead = cam.lead ?? 0;
  c.lookAt(s.position.x - fx * lead * 0.0, s.position.y + cam.look, s.position.z - fz * lead * 0.0);
  if (cam.roll) c.rotateZ(cam.roll * side);
  c.updateMatrixWorld(true);
  if (cam.stage && window.__hist?.length > 200) {
    // Key art: the nearest rivals are drawn on the line the player has just driven, close behind.
    const H = window.__hist;
    const gaps = cam.stage;
    const rivals = r.karts.filter((k) => k !== me).sort((a, b) => a.state.position.distanceTo(s.position) - b.state.position.distanceTo(s.position));
    let i = H.length - 1, run = 0, gi = 0;
    while (i > 0 && gi < gaps.length && gi < rivals.length) {
      run += H[i].p.distanceTo(H[i - 1].p);
      i--;
      if (run >= gaps[gi][0]) {
        const h = H[i];
        const k = rivals[gi];
        const sx = Math.cos(h.h), sz = -Math.sin(h.h);
        k.object.position.set(h.p.x + sx * gaps[gi][1], h.p.y, h.p.z + sz * gaps[gi][1]);
        k.object.quaternion.copy(h.q);
        k.object.updateMatrixWorld(true);
        gi++;
      }
    }
  }
  g.render(0);
  let near = 0;
  for (const k of r.karts) {
    if (k === me) continue;
    const p = k.object.position;
    const v = c.position.clone().set(p.x, p.y + 0.5, p.z);
    const dist = v.distanceTo(c.position);
    v.project(c);
    if (Math.abs(v.x) < 0.92 && Math.abs(v.y) < 0.85 && v.z < 1 && v.z > -1 && dist < 26) near++;
  }
  return { near };
}

function restoreCamera() {
  const c = window.__tkr.game.camera;
  const s = window.__camSave;
  if (!s) return;
  c.position.copy(s.p);
  c.quaternion.copy(s.q);
  c.fov = s.fov;
  c.updateProjectionMatrix();
  window.__camSave = null;
}

// [metres behind along the player's path, metres to the side]
const STAGE_GAPS = process.env.NOSTAGE ? null : [[4.2, 1.7], [7.6, -1.6], [11.5, 0.9], [15.5, -1.9]];
const browser = await launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1.5 });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('tkr.lang', 'en');
      localStorage.setItem('tkr.nudged', '1');
      if (!localStorage.getItem('tkr.local.user')) localStorage.setItem('tkr.local.user', JSON.stringify({ coins: 300, xp: 120 }));
    } catch {}
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.warn('  [pageerror]', e.message));
  await page.goto(`${BASE}/?auto=1&gfx=high`, { waitUntil: 'load', timeout: 90000 });
  await page.waitForFunction(() => window.__turboKartRush && document.querySelector('.panel-title-screen'), null, { timeout: 60000 });
  await sleep(1500);

  const picked = await page.evaluate(
    async ([racer, track]) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const byText = (sel, text) => [...document.querySelectorAll(sel)].find((n) => n.textContent.toLowerCase().includes(text.toLowerCase()));
      document.querySelector('.single-toggle').click();
      await wait(700);
      const c = byText('.char-card', racer);
      c?.click();
      [...document.querySelectorAll('.panel-chars .actions button')].at(-1).click();
      await wait(700);
      const t = byText('.track-card', track);
      t?.click();
      await wait(250);
      [...document.querySelectorAll('.panel-tracks .actions button')].at(-1).click();
      return { racer: !!c, track: !!t, cls: t?.className, cards: document.querySelectorAll('.track-card').length };
    },
    [RACER, TRACK],
  );
  console.log('picked', JSON.stringify(picked));
  if (!picked.racer || !picked.track) throw new Error('racer or circuit card not found');
  await page.waitForFunction(() => document.getElementById('ui').dataset.state === 'countdown', null, { timeout: 90000 });
  await hideChrome(page, { hud: false });
  await page.addStyleTag({ content: '.coach-card, .hud-feed, .hud-hints, .mute-indicator, .orientation-gate { display: none !important; } * { cursor: none !important; }' });
  await takeControlOfTime(page);
  await attachActionLog(page);

  for (let i = 0; i < 400; i++) {
    await page.evaluate((dt) => window.__step(dt, 3), STEP);
    if ((await page.evaluate(() => document.getElementById('ui').dataset.state)) === 'racing') break;
  }
  if (process.env.SHOWOFF) {
    await page.evaluate(() => {
      const r = window.__tkr.getRace();
      const me = r.karts.find((k) => k.state.isPlayer);
      const orig = me.setInput.bind(me);
      let hold = 0;
      window.__hist = [];
      me.setInput = (inp) => {
        const st = me.state;
        window.__hist.push({ p: st.position.clone(), q: st.quaternion.clone(), h: st.heading });
        if (window.__hist.length > 900) window.__hist.shift();
        if (Math.abs(inp.steer) > 0.28 && !st.isSpinning) hold = 70;
        else hold--;
        orig({ ...inp, drift: inp.drift || hold > 0 });
      };
    });
  }
  await page.evaluate(([dt, n]) => window.__step(dt, n), [STEP, Math.round(Number(SKIP) * FPS)]);

  const total = Math.round(Number(SECONDS) * FPS);
  if (MODE === 'race') {
    const scores = [];
    const t0 = Date.now();
    for (let i = 0; i < total; i++) {
      await page.evaluate((dt) => window.__step(dt), STEP);
      scores.push(await sampleAction(page));
      await page.screenshot({ path: `${OUT}/f${String(i).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 93 });
      if (i % 90 === 0) console.log(`  ${slug} frame ${i}/${total} ${((Date.now() - t0) / 1000).toFixed(0)}s`, JSON.stringify(scores.at(-1)));
      if (scores.at(-1)?.state !== 'racing') break;
    }
    writeFileSync(`${OUT}/scores.json`, JSON.stringify(scores));
  } else {
    let shots = 0;
    let cooldown = 0;
    const want = (process.env.CAMS || 'front,low,rear').split(',');
    for (let i = 0; i < total && shots < Number(process.env.MAX || 30); i++) {
      await page.evaluate((dt) => window.__step(dt), STEP);
      if (cooldown-- > 0) continue;
      const a = await sampleAction(page);
      if (!a || a.state !== 'racing') break;
      const good = process.env.ALL ? !a.spin : a.drift >= Number(process.env.STAGE || 1) && !a.spin && !a.air;
      if (!good) continue;
      let saved = 0;
      for (const name of want) {
        for (const side of [1, -1]) {
          const info = await page.evaluate(placeCamera, { ...CAMERAS[name], side, stage: STAGE_GAPS });
          if (info.near < Number(process.env.NEAR || 0)) continue;
          saved++;
          await page.screenshot({ path: `${OUT}/h${String(i).padStart(4, '0')}_${name}${side > 0 ? 'R' : 'L'}_d${a.drift}b${a.boost}_n${info.near}.jpg`, type: 'jpeg', quality: 95 });
        }
      }
      await page.evaluate(restoreCamera);
      if (saved) { shots++; cooldown = Number(process.env.EVERY || 15); }
    }
    console.log(`  ${slug}: ${shots} hero moments`);
  }
  await ctx.close();
} finally {
  await browser.close();
}
