// The QA issues CGQA-70 to 75, each played out in a browser: what QA did, and what should happen.
//
//   node tools/qa-issues-check.mjs [base=http://localhost:5178] [--cg http://localhost:5182] [--only 72,73] [--out dir] [--report]
//
// <base> is the default (Verse8) edition's dev server: the checks reach into the running game
// (`window.__turboKartRush`, and `window.__tkr` once a race is built). --cg is the CrazyGames
// edition's dev server (`npx vite --mode crazygames --port 5182`), used to read what wording that
// edition ships. Each check prints PASS or FAIL with the issue ID. Exit code 1 on a failure;
// --report only prints (for the "before" run on an older tree).
//
//   CGQA-72  racer picker: the mouse travelling from a card to NEXT changes nothing; a click
//            picks, NEXT or Enter goes on, a second click on the picked card does not
//   CGQA-73  circuit picker the same way; a cup chip shows the cup (circuits, points) and only
//            its own start button starts it; the daily challenge picks a kart, then a start button
//   CGQA-70  the garage's pass button says "garage pass" and shows what the pass holds before
//            buying; the CrazyGames edition ships no wording about a pass
//   CGQA-71  every row of the records board and the daily board has a kart picture, rows are one
//            height, the kart's name is not cut
//   CGQA-74  a mission on a circuit the account has not opened says so, and what opens it
//   CGQA-75  a respawn with the throttle held shows no start gauge and no stall banner, and builds
//            no charge; holding it on the grid still does
//   CGQA-76  Canyon Rally driven a lap by the AI: the road ahead is captured every few seconds (the
//            mesas used to stand on it), and the kart never stops against rock
//   CGQA-77  in a real race the player's kart, shrunk and under a star, is pushed into another kart
//            for three seconds: every kart and the camera stay at real numbers, no frame error,
//            the picture is not a white screen
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const puppeteer = createRequire('file:///Users/hytae/Downloads/cryzen-downloader/')('puppeteer');

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const REPORT = argv.includes('--report');
const BASE = argv.find((a, i) => !a.startsWith('--') && !['--cg', '--only', '--out'].includes(argv[i - 1])) || 'http://localhost:5178';
const CG = flag('--cg');
const ONLY = (flag('--only') || '70,71,72,73,74,75,76,77').split(',').map((s) => s.trim());
const OUT = flag('--out') || 'marketing/.audit/qa-issues';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (id, name, pass, detail = '') => {
  results.push({ id, name, pass: Boolean(pass) });
  console.log(`${pass ? 'PASS' : 'FAIL'}  CGQA-${id}  ${name}${detail ? `  (${detail})` : ''}`);
};

const browser = await puppeteer.launch({
  headless: 'new',
  args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-gl=angle', '--use-angle=metal', '--disable-background-timer-throttling', '--mute-audio'],
});

const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

/**
 * A page on the lobby. `record` is the in-page account (localServer's `tkr.local.user`); without
 * one the account is new. The coach, the first-visit race and auto-advance are switched off.
 */
async function lobby({ lang = 'ko', width = 1280, height = 720, touch = false, record = null, url = BASE } = {}) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: touch, hasTouch: touch });
  await page.evaluateOnNewDocument(
    (lang, record) => {
      try {
        if (!sessionStorage.getItem('qa.init')) {
          localStorage.clear();
          sessionStorage.setItem('qa.init', '1');
          if (record) localStorage.setItem('tkr.local.user', record);
        }
        localStorage.setItem('tkr.lang', lang);
        for (const k of ['tkr.coach', 'tkr.firstRace', 'tkr.seenControls']) localStorage.setItem(k, '1');
        localStorage.setItem('tkr.autoNext', '0');
      } catch {}
    },
    lang,
    record,
  );
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${url}/?lobby`, { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('ui')?.dataset.state === 'title' && window.__turboKartRush, { timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  await sleep(1800);
  await page.evaluate(() => document.querySelector('.attendance-close')?.click());
  await sleep(500);
  return { page, errors };
}
const state = (page) => page.evaluate(() => document.getElementById('ui')?.dataset.state);
const center = (page, sel, i = 0) =>
  page.evaluate(
    (sel, i) => {
      const e = [...document.querySelectorAll(sel)].filter((n) => n.offsetParent !== null)[i];
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    sel,
    i,
  );
async function clickSel(page, sel, i = 0) {
  const c = await center(page, sel, i);
  if (!c) throw new Error(`nothing visible at ${sel}[${i}]`);
  await page.mouse.click(c.x, c.y);
  await sleep(350);
}
/** Moves the mouse the way a hand does: from one element's centre to another's, through what lies between. */
async function travel(page, fromSel, fromI, toSel, toI = 0) {
  const a = await center(page, fromSel, fromI);
  const b = await center(page, toSel, toI);
  if (!a || !b) throw new Error('travel: an end is missing');
  await page.mouse.move(a.x, a.y);
  await page.mouse.move(b.x, b.y, { steps: 30 });
  await sleep(250);
}
const indexOfSelected = (page, sel) =>
  page.evaluate((sel) => [...document.querySelectorAll(sel)].findIndex((n) => n.classList.contains('selected')), sel);
const panelActive = (page, cls) => page.evaluate((cls) => Boolean(document.querySelector(`.${cls}.active`)), cls);
/** True once a race is being built or run. */
const racing = (page) => page.evaluate(() => ['loading', 'countdown', 'racing'].includes(document.getElementById('ui')?.dataset.state));

async function run(id, title, fn) {
  if (!ONLY.includes(String(id))) return;
  console.log(`\n--- CGQA-${id}: ${title}`);
  try {
    await fn();
  } catch (err) {
    check(id, `${title}: ran to the end`, false, err.message);
  }
}

// ---------------------------------------------------------------- CGQA-72
await run(72, 'racer picker', async () => {
  const { page, errors } = await lobby();
  await clickSel(page, '.single-toggle');
  await page.waitForFunction(() => document.querySelector('.panel-chars.active'), { timeout: 10000 });
  await sleep(600);
  const cards = await page.evaluate(() => document.querySelectorAll('.char-card').length);
  // QA's case: from the seventh card down to NEXT. The path runs over the last row of cards.
  await clickSel(page, '.char-card', 6);
  check(72, 'a click on a card picks it', (await indexOfSelected(page, '.char-card')) === 6);
  await travel(page, '.char-card', 6, '.panel-chars .next-btn');
  const after = await indexOfSelected(page, '.char-card');
  check(72, 'travelling to NEXT leaves the pick where it was', after === 6, `picked card ${after + 1} of ${cards}`);
  // Every starting card, each straight to NEXT.
  const moved = [];
  for (let i = 0; i < cards; i++) {
    await clickSel(page, '.char-card', i);
    await travel(page, '.char-card', i, '.panel-chars .next-btn');
    const now = await indexOfSelected(page, '.char-card');
    if (now !== i) moved.push(`${i + 1}->${now + 1}`);
  }
  check(72, `no card's pick moves on the way to NEXT (all ${cards})`, moved.length === 0, moved.join(' ') || 'none moved');
  // A second click on the picked card does not go on by itself.
  await clickSel(page, '.char-card', 1);
  await clickSel(page, '.char-card', 1);
  check(72, 'a second click on the picked card stays on the racer picker', await panelActive(page, 'panel-chars'));
  // Keyboard: arrows move the pick, Enter goes on.
  await page.keyboard.press('ArrowRight');
  await sleep(200);
  const byKey = await indexOfSelected(page, '.char-card');
  check(72, 'the arrow keys still move the pick', byKey === 2, `card ${byKey + 1}`);
  // A free racer away from the last row (QA started from one): NEXT must go on with it, not with
  // a locked premium kart from the row the mouse crossed.
  const free = await page.evaluate((n) => window.__turboKartRush.mainMenu.characters.findIndex((c, i) => !c.premium && i >= 4 && i < n - 4), cards);
  await clickSel(page, '.char-card', free);
  await travel(page, '.char-card', free, '.panel-chars .next-btn');
  await clickSel(page, '.panel-chars .next-btn');
  const went = await page.evaluate(() => ({
    lock: Boolean(document.querySelector('.lock-sheet:not(.hidden)')),
    kart: window.__turboKartRush.mainMenu.highlightedCharacter.id,
  }));
  const freeId = await page.evaluate((i) => window.__turboKartRush.mainMenu.characters[i].id, free);
  check(72, 'NEXT goes on with the card that was clicked, no locked-kart sheet', (await panelActive(page, 'panel-tracks')) && !went.lock && went.kart === freeId, `clicked ${freeId}, went on with ${went.kart}${went.lock ? ', lock sheet up' : ''}`);
  await page.screenshot({ path: `${OUT}/72-after-next.png` });
  check(72, 'no page error', errors.length === 0, errors.join(' | '));
  await page.close();
});

// ---------------------------------------------------------------- CGQA-73
await run(73, 'circuit picker, cups, daily challenge', async () => {
  // Circuits.
  {
    const { page, errors } = await lobby();
    await clickSel(page, '.single-toggle');
    await page.waitForFunction(() => document.querySelector('.panel-chars.active'), { timeout: 10000 });
    await clickSel(page, '.panel-chars .next-btn');
    await page.waitForFunction(() => document.querySelector('.panel-tracks.active'), { timeout: 10000 });
    await sleep(500);
    await clickSel(page, '.track-card', 1);
    check(73, 'a click on a circuit picks it and starts nothing', (await indexOfSelected(page, '.track-card')) === 1 && !(await racing(page)));
    await clickSel(page, '.track-card', 1);
    await sleep(600);
    check(73, 'a second click on the picked circuit starts nothing', !(await racing(page)));
    if (!(await racing(page))) {
      await travel(page, '.track-card', 1, '.panel-tracks .start');
      const now = await indexOfSelected(page, '.track-card');
      check(73, 'travelling to START RACE leaves the circuit where it was', now === 1, `circuit ${now + 1}`);
      const want = await page.evaluate(() => window.__turboKartRush.mainMenu.tracks[1]?.id ?? null);
      await clickSel(page, '.panel-tracks .start');
      await page.waitForFunction(() => window.__tkr?.getRace?.(), { timeout: 30000 }).catch(() => {});
      const got = await page.evaluate(() => window.__tkr?.getRace?.()?.settings?.trackId ?? null);
      check(73, 'START RACE starts the picked circuit', Boolean(got) && (!want || got === want), `${got}${want ? ` (picked ${want})` : ''}`);
    }
    check(73, 'circuits: no page error', errors.length === 0, errors.join(' | '));
    await page.close();
  }
  // Cups.
  {
    const { page, errors } = await lobby();
    await clickSel(page, '.single-toggle');
    await page.waitForFunction(() => document.querySelector('.panel-chars.active'), { timeout: 10000 });
    await clickSel(page, '.panel-chars .next-btn');
    await page.waitForFunction(() => document.querySelector('.panel-tracks.active'), { timeout: 10000 });
    await sleep(500);
    await clickSel(page, '.cup-chip', 0);
    await sleep(900);
    const started = await racing(page);
    check(73, 'a click on a cup chip starts nothing', !started);
    if (!started) {
      const sheet = await page.evaluate(() => {
        const s = document.querySelector('.cup-sheet:not(.hidden)');
        return s ? { text: s.innerText.replace(/\s+/g, ' '), circuits: s.querySelectorAll('.cup-sheet-track').length } : null;
      });
      check(73, 'it shows the cup: its circuits and how points are given', Boolean(sheet) && sheet.circuits === 3 && /10/.test(sheet.text), sheet ? `${sheet.circuits} circuits: ${sheet.text.slice(0, 120)}` : 'no cup sheet');
      await page.screenshot({ path: `${OUT}/73-cup-sheet.png` });
      if (sheet) {
        await page.keyboard.press('Escape');
        await sleep(400);
        const closed = await page.evaluate(() => !document.querySelector('.cup-sheet:not(.hidden)'));
        check(73, 'Escape closes the cup sheet and starts nothing', closed && !(await racing(page)));
        await clickSel(page, '.cup-chip', 0);
        await clickSel(page, '.cup-sheet .cup-start');
        await page.waitForFunction(() => window.__tkr?.getRace?.(), { timeout: 30000 }).catch(() => {});
        const cup = await page.evaluate(() => ({ cup: window.__turboKartRush?.cup?.id ?? null, track: window.__tkr?.getRace?.()?.settings?.trackId ?? null }));
        check(73, "the cup sheet's start button starts the cup at its first circuit", cup.cup === 'rookie' && cup.track === 'sunny_circuit', JSON.stringify(cup));
      }
    }
    check(73, 'cups: no page error', errors.length === 0, errors.join(' | '));
    await page.close();
  }
  // Daily challenge.
  {
    const { page, errors } = await lobby();
    await clickSel(page, '.daily-toggle');
    await page.waitForFunction(() => document.querySelector('.screen.daily:not(.hidden) .daily-kart:not([disabled])'), { timeout: 15000 });
    await sleep(400);
    await clickSel(page, '.daily-kart:not([disabled])', 0);
    await sleep(800);
    const started = await racing(page);
    check(73, 'daily: a click on a kart starts nothing', !started);
    if (!started) {
      const picked = await page.evaluate(() => document.querySelector('.daily-kart.selected')?.textContent?.trim() ?? null);
      const startBtn = await page.evaluate(() => {
        const b = document.querySelector('.screen.daily .daily-start');
        return b && b.offsetParent !== null ? { disabled: b.disabled, text: b.textContent.trim() } : null;
      });
      check(73, 'daily: the kart is picked and a start button is there', Boolean(picked) && Boolean(startBtn) && !startBtn.disabled, `${picked} / ${startBtn ? startBtn.text : 'no start button'}`);
      await page.screenshot({ path: `${OUT}/73-daily.png` });
      if (startBtn) {
        await clickSel(page, '.screen.daily .daily-start');
        await page.waitForFunction(() => window.__tkr?.getRace?.(), { timeout: 30000 }).catch(() => {});
        const run = await page.evaluate(() => Boolean(window.__turboKartRush?.dailyRun) && Boolean(window.__tkr?.getRace?.()));
        check(73, "daily: the start button starts today's run", run);
      }
    }
    check(73, 'daily: no page error', errors.length === 0, errors.join(' | '));
    await page.close();
  }
});

// ---------------------------------------------------------------- CGQA-70
await run(70, 'garage pass', async () => {
  for (const lang of ['ko', 'en']) {
    const { page, errors } = await lobby({ lang });
    await clickSel(page, '.garage-toggle');
    await page.waitForFunction(() => document.querySelector('.screen.garage:not(.hidden)'), { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('.garage-unlock:not(.hidden)'), { timeout: 15000 }).catch(() => {});
    await sleep(600);
    const btn = await page.evaluate(() => document.querySelector('.garage-unlock:not(.hidden)')?.textContent?.trim() ?? null);
    const passName = lang === 'ko' ? /차고 패스/ : /GARAGE PASS/i;
    const oldName = lang === 'ko' ? /차고 해금/ : /UNLOCK GARAGE|UNLOCK EVERYTHING/i;
    check(70, `${lang}: the garage's button is called the garage pass`, Boolean(btn) && passName.test(btn) && !oldName.test(btn), btn ?? 'no button');
    if (btn) await clickSel(page, '.garage-unlock');
    await sleep(800);
    const sheet = await page.evaluate(() => {
      const s = document.querySelector('.pass-sheet:not(.hidden)');
      const shop = Boolean(document.querySelector('.v8-mock'));
      return { text: s ? s.innerText.replace(/\s+/g, ' ') : null, shop };
    });
    const t = sheet.text ?? '';
    const want = lang === 'ko' ? [/프리미엄 카트 7/, /73/, /14/, /영구/] : [/7 premium karts/i, /73/, /14/, /for good|permanent/i];
    check(
      70,
      `${lang}: pressing it shows what the pass holds before any purchase`,
      Boolean(sheet.text) && !sheet.shop && want.every((re) => re.test(t)),
      sheet.text ? t.slice(0, 160) : sheet.shop ? 'went straight to the shop' : 'nothing shown',
    );
    await page.screenshot({ path: `${OUT}/70-pass-${lang}.png` });
    const words = await page.evaluate(() => document.querySelector('.screen.garage')?.innerText ?? '');
    check(70, `${lang}: the garage never calls it by its old name`, !oldName.test(words));
    check(70, `${lang}: no page error`, errors.length === 0, errors.join(' | '));
    await page.close();
  }
  if (CG) {
    for (const lang of ['ko', 'en']) {
      const src = await (await fetch(`${CG}/src/core/locales/${lang}.ts`)).text();
      const hits = src.match(/garage pass|차고 패스|the pass\b|패스로/gi) ?? [];
      check(70, `CrazyGames ${lang}: no wording about a pass is shipped`, hits.length === 0, hits.join(', ') || 'none');
    }
  } else {
    console.log('(skipped the CrazyGames wording: no --cg server)');
  }
});

// ---------------------------------------------------------------- CGQA-71
await run(71, 'kart pictures on the boards', async () => {
  for (const size of [{ width: 1280, height: 720, touch: false }, { width: 844, height: 390, touch: true }]) {
    const tag = `${size.width}x${size.height}`;
    const { page, errors } = await lobby(size);
    // Half the rows carry a garage look, half (older records, a plain kart) carry none.
    const sample = await page.evaluate(async () => {
      const { packCosmetics, unpackCosmetics } = await import('/src/core/cosmetics.ts');
      const look = packCosmetics({ ...unpackCosmetics(''), body: 0xff3366, accent: 0x22ddff });
      const ids = ['zippy', 'kai', 'fennec', 'bram', 'tubby', 'vera', 'brine', 'rosa', 'pixel', 'max'];
      return ids.map((id, i) => ({ characterId: id, cos: i % 2 ? '' : look, name: `RACER${i + 1}`, timeMs: 61000 + i * 731, difficulty: 'normal' }));
    });
    // Records board.
    await clickSel(page, '.records-toggle');
    await page.waitForFunction(() => document.querySelector('.lb:not(.hidden)'), { timeout: 10000 });
    const injected = await page.evaluate((rows) => {
      const lb = window.__turboKartRush.leaderboard;
      if (typeof lb.renderRows !== 'function') return false;
      lb.renderRows({ rows, myRank: null, myBest: null }, '');
      return true;
    }, sample);
    if (!injected) check(71, `${tag}: records rows can be put up for a test`, false, 'no renderRows on the panel (before the fix the rows exist only inside the host)');
    else {
      await sleep(1500);
      const m = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('.lb .lb-row')];
        return rows.map((r) => {
          const img = r.querySelector('img.lb-kart-thumb');
          const name = r.querySelector('.lb-kart-name');
          const cell = r.querySelector('.lb-kart');
          return {
            h: Math.round(r.getBoundingClientRect().height),
            pic: Boolean(img && img.src && img.complete && img.naturalWidth > 0),
            cut: name ? name.scrollWidth > name.clientWidth + 1 : true,
            shown: cell ? cell.offsetParent !== null : false,
            name: name?.textContent ?? '',
          };
        });
      });
      const shown = m.filter((r) => r.shown);
      const heights = [...new Set(m.map((r) => r.h))];
      check(71, `${tag}: every records row has its kart's picture`, shown.length === m.length && shown.every((r) => r.pic), `${shown.filter((r) => r.pic).length}/${m.length}`);
      check(71, `${tag}: records rows are one height`, heights.length === 1, heights.join('/') + 'px');
      check(71, `${tag}: no kart name is cut on the records board`, shown.every((r) => !r.cut), shown.filter((r) => r.cut).map((r) => r.name).join(', ') || 'none');
      await page.screenshot({ path: `${OUT}/71-records-${tag}.png` });
    }
    await page.keyboard.press('Escape');
    await sleep(400);
    // Daily board.
    await clickSel(page, '.daily-toggle');
    await page.waitForFunction(() => document.querySelector('.screen.daily:not(.hidden)'), { timeout: 10000 });
    await page.evaluate((rows) => window.__turboKartRush.daily.renderBoard({ rows, myRank: 3, used: false, entries: rows.length, myTimeMs: 0 }), sample);
    await sleep(1500);
    const d = await page.evaluate(() =>
      [...document.querySelectorAll('.daily-board .daily-row')].map((r) => {
        const img = r.querySelector('img.daily-thumb');
        return { h: Math.round(r.getBoundingClientRect().height), pic: Boolean(img && img.src && img.complete && img.naturalWidth > 0), kart: r.querySelector('.daily-kart-label')?.textContent ?? '' };
      }),
    );
    const dh = [...new Set(d.map((r) => r.h))];
    check(71, `${tag}: every daily board row has its kart's picture`, d.length > 0 && d.every((r) => r.pic), `${d.filter((r) => r.pic).length}/${d.length}`);
    check(71, `${tag}: daily board rows are one height`, dh.length === 1, dh.join('/') + 'px');
    check(71, `${tag}: the daily board names each row's kart`, d.length > 0 && d.every((r) => r.kart), d.map((r) => r.kart || '-').join(', '));
    await page.screenshot({ path: `${OUT}/71-daily-${tag}.png` });
    check(71, `${tag}: no page error`, errors.length === 0, errors.join(' | '));
    await page.close();
  }
});

// ---------------------------------------------------------------- CGQA-74
await run(74, 'mission on a locked circuit', async () => {
  // An account on its second day with no finished race: four circuits open, Stunt Park (seventh in
  // the picker order) still shut, and today's easy mission asks for it.
  const record = JSON.stringify({
    coins: 120,
    xp: 40,
    lad: { all: false, day: yesterday, r: 0, f: 0, p: 0, w: 0, d: 0 },
    mis: { day: today, ids: ['track:stunt_park', 'drift', 'win'], p: [0, 0, 0], done: [false, false, false], bonus: false },
  });
  for (const lang of ['ko', 'en']) {
    const { page, errors } = await lobby({ lang, record });
    await clickSel(page, '.missions-toggle');
    await page.waitForFunction(() => document.querySelector('.missions-list .mission-card'), { timeout: 15000 });
    await sleep(500);
    const card = await page.evaluate(() => {
      const c = document.querySelector('.missions-list .mission-card');
      const lock = c?.querySelector('.mission-lock');
      return { title: c?.querySelector('.mission-title')?.textContent ?? '', lock: lock && lock.offsetParent !== null ? lock.textContent.trim() : null };
    });
    check(74, `${lang}: the mission on a shut circuit says it is shut and what opens it`, Boolean(card.lock) && /3/.test(card.lock), `${card.title} | ${card.lock ?? 'no lock note'}`);
    const others = await page.evaluate(() => [...document.querySelectorAll('.missions-list .mission-card')].slice(1).filter((c) => c.querySelector('.mission-lock')).length);
    check(74, `${lang}: missions that need no circuit carry no lock note`, others === 0);
    await page.screenshot({ path: `${OUT}/74-missions-${lang}.png` });
    check(74, `${lang}: no page error`, errors.length === 0, errors.join(' | '));
    await page.close();
  }
});

// ---------------------------------------------------------------- CGQA-75
await run(75, 'respawn with the throttle held', async () => {
  const { page, errors } = await lobby();
  await clickSel(page, '.single-toggle');
  await page.waitForFunction(() => document.querySelector('.panel-chars.active'), { timeout: 10000 });
  await clickSel(page, '.panel-chars .next-btn');
  await page.waitForFunction(() => document.querySelector('.panel-tracks.active'), { timeout: 10000 });
  await clickSel(page, '.panel-tracks .start');
  await page.waitForFunction(() => document.getElementById('ui')?.dataset.state === 'countdown', { timeout: 30000 });
  // On the grid: a second of throttle is the rocket start, and it shows.
  await page.keyboard.down('KeyW');
  let grid = { gauge: false, charge: 0 };
  for (let i = 0; i < 10; i++) {
    await sleep(100);
    const s = await page.evaluate(() => ({ gauge: Boolean(document.querySelector('.hud-charge.visible')), charge: window.__tkr.getRace().karts[window.__tkr.getRace().localKartId].state.startCharge }));
    grid = { gauge: grid.gauge || s.gauge, charge: Math.max(grid.charge, s.charge) };
  }
  await page.keyboard.up('KeyW');
  check(75, 'on the grid the throttle still charges the start, with its gauge', grid.gauge && grid.charge > 0.5, `charge ${grid.charge.toFixed(2)} s`);
  await page.waitForFunction(() => document.getElementById('ui')?.dataset.state === 'racing', { timeout: 15000 });
  await sleep(2500);
  // Off the road: the rescue drone, the set-down and the wait after it, all with the throttle down.
  await page.evaluate(() => {
    const r = window.__tkr.getRace();
    const rm = r.raceManager;
    rm.respawn(rm.playerTracker);
  });
  await page.keyboard.down('KeyW');
  const seen = { gauge: 0, charge: 0, banner: 0, frozen: 0, samples: 0 };
  const stall = await page.evaluate(async () => (await import('/src/core/i18n.ts')).t('hud.overcharge'));
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    const s = await page.evaluate((stall) => {
      const r = window.__tkr.getRace();
      const st = r.karts[r.localKartId].state;
      return {
        gauge: Boolean(document.querySelector('.hud-charge.visible')),
        charge: st.startCharge,
        frozen: st.isFrozen,
        banner: [...document.querySelectorAll('.hud-msg')].some((n) => n.textContent === stall),
      };
    }, stall);
    seen.samples++;
    if (s.frozen) seen.frozen++;
    if (s.gauge) seen.gauge++;
    if (s.banner) seen.banner++;
    seen.charge = Math.max(seen.charge, s.charge);
  }
  await page.keyboard.up('KeyW');
  check(75, 'the respawn did happen (the kart was held for it)', seen.frozen >= 15, `${seen.frozen} of ${seen.samples} samples frozen`);
  check(75, 'no start gauge during the respawn', seen.gauge === 0, `${seen.gauge} samples with the gauge`);
  check(75, 'no charge builds during the respawn', seen.charge === 0, `${seen.charge.toFixed(2)} s`);
  check(75, 'no stall banner during the respawn', seen.banner === 0, `${seen.banner} samples with "${stall}"`);
  check(75, 'no page error', errors.length === 0, errors.join(' | '));
  await page.close();
});

/** Starts a race from code on the dev server (any circuit, locked or not) and waits for GO. */
async function raceOn(page, trackId) {
  await page.evaluate((trackId) => {
    void window.__turboKartRush.startRaceGated({ characterId: 'zippy', trackId, difficulty: 'normal', laps: 3, mode: 'solo' });
  }, trackId);
  await page.waitForFunction(() => window.__tkr?.getRace?.() && document.getElementById('ui')?.dataset.state === 'racing', { timeout: 60000 });
}

// ---------------------------------------------------------------- CGQA-76
await run(76, 'Canyon Rally mesas', async () => {
  const { page, errors } = await lobby({ lang: 'en' });
  await raceOn(page, 'canyon_rally');
  await page.evaluate(async () => {
    const { AIDriver } = await import('/src/ai/AIDriver.ts');
    const r = window.__tkr.getRace();
    r.playerAutoDriver = new AIDriver(r.karts[r.localKartId], 'hard', 0);
  });
  let stalls = 0;
  let last = null;
  for (let i = 0; i < 12; i++) {
    await sleep(5000);
    const at = await page.evaluate(() => {
      const r = window.__tkr.getRace();
      const s = r.karts[r.localKartId].state;
      return { x: s.position.x, z: s.position.z, speed: s.speed, t: s.trackT, lap: s.lap };
    });
    if (last && Math.hypot(at.x - last.x, at.z - last.z) < 3) stalls++;
    last = at;
    await page.screenshot({ path: `${OUT}/76-canyon-${String(i + 1).padStart(2, '0')}.png` });
  }
  const lap = await page.evaluate(() => window.__tkr.getRace().karts[window.__tkr.getRace().localKartId].state.lap);
  check(76, 'the AI drives Canyon Rally without stopping against rock', stalls === 0, `${stalls} of 12 stretches of 5 s barely moved, lap ${lap}`);
  check(76, 'twelve captures of the road ahead taken (look at them)', true, `${OUT}/76-canyon-*.png`);
  check(76, 'no page error', errors.length === 0, errors.join(' | '));
  await page.close();
});

// ---------------------------------------------------------------- CGQA-77
await run(77, 'shrunk and under a star, into another kart', async () => {
  const { page, errors } = await lobby({ lang: 'en' });
  const frameErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && /frame error|NaN|non-finite/i.test(m.text())) frameErrors.push(m.text().slice(0, 160));
  });
  await raceOn(page, 'sunny_circuit');
  await sleep(2500);
  const result = await page.evaluate(async () => {
    const r = window.__tkr.getRace();
    const me = r.karts[r.localKartId];
    const other = r.karts.find((k) => k !== me);
    const bad = [];
    const finite = (v) => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
    // Both arrangements QA could meet: the player shrunk under a star into a plain kart, then the
    // other kart shrunk under a star into the player.
    for (const [a, b] of [
      [me, other],
      [other, me],
    ]) {
      a.applyShrink(6);
      a.applyStar(6);
      for (let f = 0; f < 90; f++) {
        // Keep pushing them into each other: put b just ahead of a, a driving into it.
        const fwd = { x: Math.sin(a.state.heading ?? 0), z: Math.cos(a.state.heading ?? 0) };
        b.state.position.set(a.state.position.x + fwd.x * 0.6, a.state.position.y, a.state.position.z + fwd.z * 0.6);
        await new Promise((res) => requestAnimationFrame(res));
        for (const k of r.karts) if (!finite(k.state.position) || !finite(k.state.velocity)) bad.push(`kart ${k.state.id} at frame ${f}`);
        const cam = window.__tkr.game.camera?.position;
        if (cam && !finite(cam)) bad.push(`camera at frame ${f}`);
        if (bad.length) return { bad };
      }
    }
    return { bad };
  });
  await sleep(800);
  await page.screenshot({ path: `${OUT}/77-after-bump.png` });
  // A white screen: read the picture straight after the game draws it to the screen (the canvas
  // keeps no copy to read later), at a grid of 96 points.
  const white = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const ren = window.__tkr.renderer;
        const draw = ren.render.bind(ren);
        ren.render = (scene, camera) => {
          draw(scene, camera);
          if (ren.getRenderTarget()) return;
          ren.render = draw;
          const gl = ren.getContext();
          const w = gl.drawingBufferWidth;
          const h = gl.drawingBufferHeight;
          const px = new Uint8Array(4);
          let bright = 0;
          let n = 0;
          for (let gy = 1; gy <= 8; gy++) {
            for (let gx = 1; gx <= 12; gx++) {
              gl.readPixels(Math.floor((gx * w) / 13), Math.floor((gy * h) / 9), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
              n++;
              if (px[0] > 240 && px[1] > 240 && px[2] > 240) bright++;
            }
          }
          resolve(bright / n);
        };
      }),
  );
  check(77, 'every kart and the camera stay at real numbers through the bumps', result.bad.length === 0, result.bad.slice(0, 3).join(', ') || '180 frames, two arrangements');
  check(77, 'no frame error in the console', frameErrors.length === 0, frameErrors.slice(0, 2).join(' | '));
  check(77, 'the screen is not white', white < 0.6, `${Math.round(white * 100)}% white pixels`);
  check(77, 'no page error', errors.length === 0, errors.join(' | '));
  await page.close();
});

const failed = results.filter((r) => !r.pass);
const byIssue = {};
for (const r of results) {
  byIssue[r.id] = byIssue[r.id] || { pass: 0, fail: 0 };
  byIssue[r.id][r.pass ? 'pass' : 'fail']++;
}
console.log('\n' + Object.entries(byIssue).map(([id, n]) => `CGQA-${id} ${n.pass}/${n.pass + n.fail}`).join('  '));
console.log(`${results.length - failed.length}/${results.length} checks passed${REPORT ? ' (report only)' : ''}`);
await browser.close();
process.exit(failed.length && !REPORT ? 1 : 0);
