// The connection to the Verse8 gameserver drops and comes back during a race (CGQA-78), in a browser.
//
//   node tools/reconnect-check.mjs [base=http://localhost:5178] [--cg http://localhost:5182] [--out dir] [--report]
//
// <base> is the default edition's dev server. The page is opened as if inside the Verse8 host
// (`?account=&auth=`), with the four SDK modules swapped, at the network, for stand-ins: no request
// leaves the machine. The stand-in gameserver answers through the in-page copy of server.js
// (localServer.ts) and can be switched off and on like DevTools' Offline: off, the socket reports
// itself gone and every request sent meanwhile vanishes; on, it reports itself back.
//
//   A. offline as the race starts, for six seconds, so the race's start goes nowhere: QA's case.
//      The finish must be paid, the results screen must not stay on "Counting coins…", and the
//      next race must start by itself.
//   B. offline at the finish line and for forty seconds after: the results screen must say it
//      could not reach the server within half a minute and go on to the next race by itself;
//      when the connection is back the race must be paid, on the screen if it is still up.
//   C (--cg): the CrazyGames edition, which has no gameserver, pays a race as before.
//
// Exit code 1 on a failure; --report prints without failing (the "before" run on an older tree).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const puppeteer = createRequire('file:///Users/hytae/Downloads/cryzen-downloader/')('puppeteer');

const argv = process.argv.slice(2);
const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
const REPORT = argv.includes('--report');
const BASE = argv.find((a, i) => !a.startsWith('--') && !['--cg', '--out'].includes(argv[i - 1])) || 'http://localhost:5178';
const CG = flag('--cg');
const OUT = flag('--out') || 'marketing/.audit/reconnect';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass: Boolean(pass) });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

// The stand-in SDK modules. They share `window.__net`, which the check drives.
const NET = `
const net = (window.__net ??= { online: true, connected: false, calls: [], subs: new Set() });
net.set ??= (patch) => { Object.assign(net, patch); for (const fn of net.subs) fn({ connected: net.connected }); };
`;
const FAKES = {
  '@agent8_gameserver.js': `${NET}
export const GameServer = { getInstance() { return {
  account: 'qa-account',
  onRoomMessage: () => () => undefined,
  remoteFunction(fn, args) {
    const sent = net.online && net.connected;
    net.calls.push({ fn, at: Math.round(performance.now()), sent });
    if (!sent) return new Promise(() => undefined);
    return import('/src/verse8/localServer.ts').then((m) => m.callLocal(fn, args));
  },
}; } };`,
  '@agent8_gameserver_dist_src_store_useGameServerStore.js': `${NET}
export const useGameServerStore = {
  getState: () => ({ connected: net.connected, account: 'qa-account', connect: () => { if (net.online) net.set({ connected: true }); } }),
  setState: (p) => net.set(p),
  subscribe: (fn) => { net.subs.add(fn); return () => net.subs.delete(fn); },
};`,
  '@verse8_platform_vanilla.js': `
export const VXShop = { init() {}, onClose() {}, refresh: () => Promise.resolve(), getItem: () => null, buyItem() {} };
export function getUser() { return null; }`,
  '@verse8_ads.js': `export const Verse8Ads = { showRewarded: () => Promise.resolve({ status: 'failed' }) };`,
};

const browser = await puppeteer.launch({
  headless: 'new',
  args: ['--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=metal', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--mute-audio'],
});

async function open(url, { fake = true } = {}) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  if (fake) {
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const u = new URL(req.url());
      const file = u.pathname.split('/').pop();
      if (u.pathname.includes('/node_modules/.vite/deps/') && FAKES[file]) {
        return void req.respond({ status: 200, contentType: 'text/javascript', body: FAKES[file] });
      }
      if (u.host !== new URL(url).host && !/^(data|blob):/.test(req.url())) return void req.abort();
      void req.continue();
    });
  }
  await page.evaluateOnNewDocument(() => {
    try {
      if (!sessionStorage.getItem('qa.init')) {
        localStorage.clear();
        sessionStorage.setItem('qa.init', '1');
        // An account that has raced before, past its first day.
        localStorage.setItem('tkr.local.user', JSON.stringify({ coins: 300, xp: 200, lad: { all: true, day: '', r: 12, f: 12, p: 3, w: 1, d: 20 } }));
      }
      localStorage.setItem('tkr.lang', 'ko');
      for (const k of ['tkr.coach', 'tkr.firstRace', 'tkr.seenControls']) localStorage.setItem(k, '1');
    } catch {}
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('ui')?.dataset.state === 'title' && window.__turboKartRush, { timeout: 60000 });
  await sleep(2500);
  await page.evaluate(() => document.querySelector('.attendance-close')?.click());
  return { page, errors };
}

const coins = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('tkr.local.user') || '{}').coins ?? 0);
const reward = (page) =>
  page.evaluate(() => {
    const row = document.querySelector('.results-rewards .reward-row');
    return {
      state: document.getElementById('ui')?.dataset.state,
      kind: row ? [...row.classList].find((c) => c.startsWith('reward-') && c !== 'reward-row') ?? '' : '',
      text: row ? row.innerText.replace(/\s+/g, ' ').slice(0, 90) : '',
      counting: Boolean(document.querySelector('.results-next-btn .auto-count')),
    };
  });

async function startRace(page) {
  await page.evaluate(() => {
    void window.__turboKartRush.startRaceGated({ characterId: 'zippy', trackId: 'sunny_circuit', difficulty: 'normal', laps: 3, mode: 'solo' });
  });
  await page.waitForFunction(() => window.__tkr?.getRace?.(), { timeout: 60000 });
  await page.evaluate(async () => {
    const { AIDriver } = await import('/src/ai/AIDriver.ts');
    const r = window.__tkr.getRace();
    r.playerAutoDriver = new AIDriver(r.karts[r.localKartId], 'hard', 0);
  });
}

/** Samples the results screen every second for `seconds`; returns the samples. */
async function watch(page, seconds) {
  const out = [];
  for (let i = 0; i < seconds; i++) {
    out.push({ t: i, ...(await reward(page)) });
    await sleep(1000);
  }
  return out;
}

// ---------------------------------------------------------------- A
{
  console.log('\n--- A: offline for six seconds as the race starts');
  const { page, errors } = await open(`${BASE}/?lobby&account=qa-account&auth=qa`);
  // Connected first, as a player in the host is.
  await page.waitForFunction(() => window.__net?.connected, { timeout: 30000 }).catch(() => {});
  const before = await coins(page);
  await page.evaluate(() => window.__net.set({ online: false, connected: false }));
  await startRace(page);
  await sleep(6000);
  await page.evaluate(() => window.__net.set({ online: true, connected: true }));
  await page.waitForFunction(() => document.getElementById('ui')?.dataset.state === 'results', { timeout: 300000 });
  const seen = await watch(page, 30);
  const last = seen[seen.length - 1];
  const paidAt = seen.find((s) => s.kind === 'reward-paid');
  const nextRace = seen.find((s) => s.state === 'countdown' || s.state === 'racing' || s.state === 'loading');
  const after = await coins(page);
  await page.screenshot({ path: `${OUT}/A-results.png` });
  check('A: the results stop counting coins and say what happened', Boolean(paidAt) || seen.some((s) => s.kind === 'reward-failed'), `last: ${last.kind} "${last.text}"`);
  check('A: the race started while offline is paid', Boolean(paidAt) && after > before, `${paidAt ? `paid ${paidAt.t} s after the results` : 'not paid'}, coins ${before} -> ${after}`);
  check('A: the next race starts by itself', Boolean(nextRace) || seen.some((s) => s.counting), nextRace ? `at ${nextRace.t} s` : seen.some((s) => s.counting) ? 'counting down' : 'no countdown');
  const calls = await page.evaluate(() => window.__net.calls.map((c) => `${c.fn}${c.sent ? '' : '(lost)'}`));
  console.log('   calls:', calls.join(' '));
  check('A: no page error', errors.length === 0, errors.join(' | '));
  await page.close();
}

// ---------------------------------------------------------------- B
{
  console.log('\n--- B: offline at the finish line, back forty seconds later');
  const { page, errors } = await open(`${BASE}/?lobby&account=qa-account&auth=qa`);
  await page.waitForFunction(() => window.__net?.connected, { timeout: 30000 }).catch(() => {});
  const before = await coins(page);
  await startRace(page);
  // Off just before the line: the player's last lap, nearly done.
  await page.waitForFunction(
    () => {
      const r = window.__tkr.getRace();
      const k = r.karts[r.localKartId].state;
      return k.lap >= r.settings.laps && k.trackT > 0.85;
    },
    { timeout: 300000, polling: 200 },
  );
  await page.evaluate(() => window.__net.set({ online: false, connected: false }));
  await page.waitForFunction(() => document.getElementById('ui')?.dataset.state === 'results', { timeout: 120000 });
  const offline = await watch(page, 40);
  const saidAt = offline.find((s) => s.kind === 'reward-failed');
  const counting = offline.find((s) => s.counting);
  await page.screenshot({ path: `${OUT}/B-offline.png` });
  check('B: within half a minute the results say the server could not be reached', Boolean(saidAt) && saidAt.t <= 30, saidAt ? `${saidAt.t} s: "${saidAt.text}"` : `still "${offline[offline.length - 1].text}"`);
  check('B: and go on counting down to the next race', Boolean(counting), counting ? `from ${counting.t} s` : 'no countdown');
  // Back: the unpaid race is settled.
  await page.evaluate(() => window.__net.set({ online: true, connected: true }));
  await sleep(4000);
  const after = await coins(page);
  const shown = await reward(page);
  await page.screenshot({ path: `${OUT}/B-back.png` });
  check('B: back online, the race is paid', after > before, `coins ${before} -> ${after}; screen: ${shown.state} ${shown.kind} "${shown.text}"`);
  check('B: no page error', errors.length === 0, errors.join(' | '));
  await page.close();
}

// ---------------------------------------------------------------- C
if (CG) {
  console.log('\n--- C: the CrazyGames edition (no gameserver) pays a race as before');
  const { page, errors } = await open(`${CG}/?lobby`, { fake: false });
  const before = await coins(page);
  await startRace(page);
  await page.waitForFunction(() => document.getElementById('ui')?.dataset.state === 'results', { timeout: 300000 });
  const seen = await watch(page, 8);
  const paid = seen.find((s) => s.kind === 'reward-paid');
  check('C: the race is paid', Boolean(paid) && (await coins(page)) > before, paid ? `"${paid.text}"` : seen[seen.length - 1].text);
  check('C: no page error', errors.length === 0, errors.join(' | '));
  await page.close();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed${REPORT ? ' (report only)' : ''}`);
await browser.close();
process.exit(failed.length && !REPORT ? 1 : 0);
