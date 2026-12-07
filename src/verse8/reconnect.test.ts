// @vitest-environment jsdom
/**
 * The connection to the Verse8 gameserver drops for a few seconds and comes back (CGQA-78).
 *
 * QA turned DevTools offline mid-race and back on: the socket reconnected, the finish never got
 * an answer, and the results screen counted coins for ever. Requests had no time limit, a client
 * that had connected once believed it still was, nothing was sent again after the reconnect, and
 * every wallet call waits in one queue behind the one that hangs.
 *
 * This plays it out against the real server.js, behind a stand-in for the gameserver SDK that can
 * lose a request on the way out, lose its answer on the way back, and drop and restore the socket.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import serverSource from '../../server.js?raw';

type Row = Record<string, any>;

// ---------------------------------------------------------------- the stand-in platform
const net = vi.hoisted(() => {
  // `online`: the network is there, so a connect attempt gets through. `connected`: the socket is up.
  const state = { online: true, connected: false, connects: 0 };
  const listeners = new Set<(s: typeof state) => void>();
  const set = (patch: Partial<typeof state>): void => {
    Object.assign(state, patch);
    for (const fn of listeners) fn(state);
  };
  return {
    state,
    set,
    store: {
      getState: () => ({ ...state, connect: () => void set({ connects: state.connects + 1, connected: state.online }) }),
      setState: set,
      subscribe: (fn: (s: typeof state) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    /** What the next calls of a function do: `lose` (never arrives), `drop` (runs, the answer is lost). */
    plan: new Map<string, ('lose' | 'drop' | 'ok')[]>(),
    calls: [] as { fn: string; fate: string }[],
    server: null as any,
  };
});

vi.mock('@agent8/gameserver', () => ({
  GameServer: {
    getInstance: () => ({
      account: 'acct',
      remoteFunction: (fn: string, args: unknown[]) => {
        const fate = net.plan.get(fn)?.shift() ?? (net.state.connected ? 'ok' : 'lose');
        net.calls.push({ fn, fate });
        if (fate === 'lose') return new Promise(() => undefined);
        const run = Promise.resolve().then(() => net.server[fn](...args));
        if (fate === 'drop') return new Promise(() => void run);
        return run;
      },
    }),
  },
}));
vi.mock('@agent8/gameserver/dist/src/store/useGameServerStore', () => ({ useGameServerStore: net.store }));
vi.mock('./embed', () => ({ inVerse8Host: () => true }));
vi.mock('./identity', () => ({ resolveIdentity: () => ({ account: 'acct' }) }));

function fakeGlobal() {
  const users: Record<string, Row> = {};
  return {
    users,
    async getUserState(account: string) {
      return { ...(users[account] ?? {}) };
    },
    async updateUserState(account: string, patch: Row) {
      users[account] = { ...(users[account] ?? {}), ...patch };
      return users[account];
    },
    async getCollectionItems() {
      return [];
    },
    async addCollectionItem(_: string, data: Row) {
      return data;
    },
    async updateCollectionItem(_: string, data: Row) {
      return data;
    },
    async deleteCollectionItem() {
      return true;
    },
    async countCollectionItems() {
      return 0;
    },
  };
}

const T0 = Date.parse('2026-12-08T10:00:00Z');
/** An account past its first day with a few races behind it. */
const VETERAN = { coins: 5000, lad: { all: true, day: '', r: 20, f: 20, p: 5, w: 2, d: 30 } };
const settings = { trackId: 'sunny_circuit', characterId: 'zippy', difficulty: 'normal', mode: 'solo' };
const report = { place: 2, retired: false, timeMs: 95000, stats: {}, daily: false, teamWon: false, cupDone: false };

let g: ReturnType<typeof fakeGlobal>;
let ent: typeof import('./entitlements');

async function load(): Promise<void> {
  vi.resetModules();
  g = fakeGlobal();
  await g.updateUserState('acct', VETERAN);
  const factory = new Function('$global', '$sender', '$room', `${serverSource}\nreturn Server;`);
  const Server = factory(g, { account: 'acct' }, {});
  net.server = new Server();
  net.plan.clear();
  net.calls.length = 0;
  net.set({ online: true, connected: false, connects: 0 });
  ent = await import('./entitlements');
}

const ms = (n: number): Promise<unknown> => vi.advanceTimersByTimeAsync(n);
/** Settles `p` while time runs, up to `limit` ms of it. Null if it is still waiting by then. */
async function within<T>(p: Promise<T>, limit: number): Promise<{ value: T } | null> {
  let out: { value: T } | null = null;
  void p.then((value) => (out = { value }));
  for (let t = 0; t < limit && !out; t += 250) await ms(250);
  return out;
}
const calls = (fn: string): number => net.calls.filter((c) => c.fn === fn).length;

describe('a dropped connection does not leave the results counting for ever (CGQA-78)', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(T0);
    await load();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Opens a race on the server, connected, and runs it for 100 s. */
  async function raced(): Promise<void> {
    ent.beginRace(settings);
    await ms(500);
    expect(calls('beginRace')).toBe(1);
    await ms(100_000);
  }

  it('the finish is answered, though the answer to the first try was lost: paid once', async () => {
    await raced();
    const before = g.users.acct.coins;
    // The finish reaches the server; its answer does not come back, and the socket drops with it.
    net.plan.set('finishRace', ['drop']);
    const done = ent.finishRace(report);
    await ms(300);
    net.set({ online: false, connected: false });
    await ms(3000);
    net.set({ online: true, connected: true });
    const out = await within(done, 40_000);
    expect(out, 'the finish never settled').not.toBeNull();
    expect(out!.value?.ok).toBe(true);
    expect(calls('finishRace')).toBe(2);
    // Paid exactly once: one race's coins on top of what the account had.
    const paid = g.users.acct.coins - before;
    expect(paid).toBe(out!.value!.earned!.total);
    expect(out!.value!.coins).toBe(g.users.acct.coins);
  });

  it('the finish is answered, though the first try never reached the server', async () => {
    await raced();
    net.plan.set('finishRace', ['lose']);
    const done = ent.finishRace(report);
    await ms(300);
    net.set({ online: false, connected: false });
    await ms(2000);
    net.set({ online: true, connected: true });
    const out = await within(done, 40_000);
    expect(out, 'the finish never settled').not.toBeNull();
    expect(out!.value?.ok).toBe(true);
    expect(calls('finishRace')).toBe(2);
  });

  it('with the server gone the finish fails in bounded time, and the queue behind it moves', async () => {
    await raced();
    net.plan.set('finishRace', ['lose', 'lose', 'lose']);
    net.plan.set('buyCosmetic', ['lose', 'lose']);
    const done = ent.finishRace(report);
    // Something else the player does meanwhile waits behind the finish in the wallet queue.
    const buy = ent.buyCosmetic('p:1');
    // Two tries of ten seconds: the results screen says it could not reach the server well
    // within half a minute.
    const out = await within(done, 25_000);
    expect(out, 'the finish never settled').not.toBeNull();
    expect(out!.value).toBeNull();
    const bought = await within(buy, 45_000);
    expect(bought, 'the call queued behind it never settled').not.toBeNull();
  });

  it('a finish that failed is paid when the connection is back, before the next race opens', async () => {
    await raced();
    const before = g.users.acct.coins;
    // Both tries of the finish vanish (the first and the one sent again).
    net.plan.set('finishRace', ['lose', 'lose']);
    const out = await within(ent.finishRace(report), 45_000);
    expect(out!.value).toBeNull();
    expect(g.users.acct.coins).toBe(before);
    const late: Row[] = [];
    ent.onLateAward((a) => late.push(a));
    // Back: the next race opens, and the race that was not settled is settled first.
    ent.beginRace(settings);
    await ms(2000);
    expect(late).toHaveLength(1);
    expect(late[0].ok).toBe(true);
    expect(g.users.acct.coins - before).toBe(late[0].earned.total);
    expect(net.calls.map((c) => c.fn).slice(-2)).toEqual(['finishRace', 'beginRace']);
  });

  it('a finish that failed while the socket was down is paid as soon as it is back, no race needed', async () => {
    await raced();
    const before = g.users.acct.coins;
    const late: Row[] = [];
    ent.onLateAward((a) => late.push(a));
    // The finish goes out into a socket that is dying: it is lost, the socket goes, and stays gone
    // longer than the finish waits.
    net.plan.set('finishRace', ['lose']);
    const done = ent.finishRace(report);
    await ms(200);
    net.set({ online: false, connected: false });
    const out = await within(done, 25_000);
    expect(out!.value).toBeNull();
    await ms(20_000);
    expect(late).toHaveLength(0);
    net.set({ online: true, connected: true });
    await ms(1500);
    expect(late).toHaveLength(1);
    expect(g.users.acct.coins - before).toBe(late[0].earned.total);
  });

  it('a check-in whose answer is lost is not sent again (it is not safe twice); it fails in bounded time', async () => {
    net.plan.set('claimAttendance', ['drop']);
    const out = await within(ent.claimAttendance(), 45_000);
    expect(out, 'the check-in never settled').not.toBeNull();
    expect(out!.value).toBeNull();
    expect(calls('claimAttendance')).toBe(1);
  });

  it('a socket that dropped is not taken for connected: the next call waits for it to be back', async () => {
    expect(await within(ent.buyCosmetic('p:1'), 5_000)).not.toBeNull();
    net.set({ online: false, connected: false });
    const buy = ent.buyCosmetic('p:2');
    await ms(1500);
    expect(calls('buyCosmetic')).toBe(1);
    net.set({ online: true, connected: true });
    const out = await within(buy, 10_000);
    expect(out!.value?.ok).toBe(true);
    expect(calls('buyCosmetic')).toBe(2);
  });
});
