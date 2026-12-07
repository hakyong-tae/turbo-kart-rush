// Verse8 GameServer connection — TS port of the battle-tested wrapper from
// server-survival-v8/src/verse8/gameserver.js (via block-blaster-v8). The load-bearing rules:
//
//   ⚠️ Connect through the SDK's zustand STORE, never GameServer.connect().
//   The SDK registers global focus listeners that re-call the store's connect() whenever
//   the store believes it is disconnected; connecting the GameServer directly leaves the
//   store's flag false forever → infinite reconnect storm on every window focus.
//
//   * Single-flight: connect() is not idempotent; all callers share one attempt.
//   * Per-caller budget: callers race the shared attempt against a timeout.
//   * Epoch-guarded writes: a stale attempt cannot clobber a fresh success.
//
// A connection that drops and comes back (CGQA-78). The SDK reconnects by itself; what this file
// has to do is not believe in a socket that is gone, and not wait for ever on a request the drop
// swallowed:
//   * The store's connected flag is followed: a drop marks this side disconnected, and the next
//     call waits for the SDK's own reconnect (connect() is called once, for the first connection,
//     and never again: a second call tears down a socket that is coming back).
//   * Every request has a time limit, and a drop ends the requests in flight at once.
//   * A request that is safe to do twice (`resend`) is sent again once the socket is back. The
//     server answers a repeated finish or double for the same race without paying again.
//   * Anything else that gets no answer is a failure (its fallback), so the wallet queue behind it
//     moves on.

import { GameServer } from '@agent8/gameserver';
import type { LadderView } from '../core/economy';
import { inVerse8Host } from './embed';
import { resolveIdentity } from './identity';

let instance: any = null;
let connected = false;
let attemptPromise: Promise<boolean> | null = null;
let connectEpoch = 0;
/** Connected once: from then on the SDK does the reconnecting, and connect() is not called again. */
let everConnected = false;
/** Called when the store reports the socket gone: requests in flight end at once. */
const dropListeners = new Set<() => void>();
/** Called when the socket is back after a drop. */
const backListeners = new Set<() => void>();
let following = false;

const CONNECT_BUDGET_MS = 6000;
/** How long one request waits for its answer. */
const REQUEST_TIMEOUT_MS = 8000;

/** Runs `fn` when the socket comes back after a drop. Returns the unsubscribe. */
export function onServerReconnect(fn: () => void): () => void {
  backListeners.add(fn);
  return () => backListeners.delete(fn);
}

/** Follows the store's connected flag from the first connection on. */
function follow(store: any): void {
  if (following || typeof store?.subscribe !== 'function') return;
  following = true;
  let was = Boolean(store.getState().connected);
  store.subscribe((state: { connected?: boolean }) => {
    const now = Boolean(state?.connected);
    if (now === was) return;
    was = now;
    if (!now) {
      connected = false;
      for (const fn of [...dropListeners]) fn();
    } else {
      connected = true;
      for (const fn of [...backListeners]) fn();
    }
  });
}

function getGameServer(): any {
  if (!instance) instance = (GameServer as any).getInstance();
  return instance;
}

async function connectViaStore(budgetMs: number): Promise<boolean> {
  // Deep import path MUST stay a literal — the package has no exports map and a variable
  // specifier (or a @vite-ignore hint) leaves the bare name in the browser output.
  const { useGameServerStore } = await import('@agent8/gameserver/dist/src/store/useGameServerStore');
  follow(useGameServerStore);
  const store = useGameServerStore.getState();
  if (store.connected) {
    everConnected = true;
    return true;
  }

  // After a drop the SDK is already reconnecting: wait for it rather than start another.
  if (!everConnected) {
    // Name the player explicitly. Left to itself the gameserver only reads `?account=`, and falls
    // back to an invented `anonymous-…` identity that a mobile webview can lose on every relaunch.
    const { account } = resolveIdentity();
    void store.connect(account ? { account } : undefined);
  }

  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (useGameServerStore.getState().connected) {
      everConnected = true;
      return true;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  // Do NOT retry connect() here — a second call would tear down a socket that may be
  // seconds from being ready.
  return false;
}

export async function ensureConnected(budgetMs = CONNECT_BUDGET_MS): Promise<boolean> {
  if (connected) return true;

  if (!attemptPromise) {
    const epoch = ++connectEpoch;
    attemptPromise = connectViaStore(budgetMs)
      .then((ok) => {
        if (epoch === connectEpoch) connected = Boolean(ok);
        return connected;
      })
      .catch((err) => {
        console.warn('[v8] gameserver connect failed:', err);
        if (epoch === connectEpoch) connected = false;
        return false;
      })
      .finally(() => {
        if (epoch === connectEpoch) attemptPromise = null;
      });
  }

  const shared = attemptPromise;
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      shared,
      new Promise<boolean>((resolve) => {
        budgetTimer = setTimeout(() => resolve(false), budgetMs);
      }),
    ]);
  } finally {
    if (budgetTimer !== undefined) clearTimeout(budgetTimer);
  }
}

export function isConnected(): boolean {
  return connected;
}

/** Account id of the connected player ('' before the socket is up) — surfaced in Settings for support. */
export function currentAccount(): string {
  if (!connected) return '';
  try {
    return String(getGameServer().account ?? '');
  } catch {
    return '';
  }
}

export interface CallOptions {
  /** How long the answer may take. */
  timeoutMs?: number;
  /**
   * Safe to do twice: sent once more when the first try gets no answer, after the socket is back.
   * Leave it off for anything the server would do twice (a grant, a check-in, a swap).
   */
  resend?: boolean;
}

type Outcome = { ok: true; value: unknown } | { ok: false; why: 'timeout' | 'dropped' | 'error'; error?: unknown };

/** One request: its answer, or why there was none (out of time, the socket dropped, an error). */
function attempt(fn: string, args: unknown[], timeoutMs: number): Promise<Outcome> {
  return new Promise<Outcome>((resolve) => {
    let done = false;
    const finish = (o: Outcome): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      dropListeners.delete(onDrop);
      resolve(o);
    };
    const onDrop = (): void => finish({ ok: false, why: 'dropped' });
    const timer = setTimeout(() => finish({ ok: false, why: 'timeout' }), timeoutMs);
    dropListeners.add(onDrop);
    try {
      Promise.resolve(getGameServer().remoteFunction(fn, args)).then(
        (value: unknown) => finish({ ok: true, value }),
        (error: unknown) => finish({ ok: false, why: 'error', error }),
      );
    } catch (error) {
      finish({ ok: false, why: 'error', error });
    }
  });
}

/** Call a server function, or return `fallback` when the platform is absent or does not answer. */
export async function callServer<T>(fn: string, args: unknown[] = [], fallback: T, budgetMs = CONNECT_BUDGET_MS, opts: CallOptions = {}): Promise<T> {
  const tries = opts.resend ? 2 : 1;
  for (let i = 1; i <= tries; i++) {
    if (!(await ensureConnected(budgetMs))) return fallback;
    const out = await attempt(fn, args, opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
    if (out.ok) return out.value as T;
    if (out.why === 'error') console.warn(`[v8] remoteFunction ${fn} failed:`, out.error);
    else console.warn(`[v8] remoteFunction ${fn}: no answer (${out.why})${i < tries ? ', sending again once the connection is back' : ''}`);
    // No answer from a socket that says it is up: it may be gone without having said so yet.
    if (out.why === 'timeout') connected = false;
  }
  return fallback;
}

/**
 * Calls a function on whichever server holds this player's account: the gameserver inside a
 * Verse8 host, the in-page copy of server.js outside one (`localServer.ts`). The account record —
 * what is owned, what is in the wallet — goes through here, so local play runs on the real rules.
 * Records and rooms stay on `callServer`: there is no leaderboard to share with nobody.
 */
export async function callBackend<T>(fn: string, args: unknown[] = [], fallback: T, budgetMs = CONNECT_BUDGET_MS, opts: CallOptions = {}): Promise<T> {
  if (inVerse8Host()) return callServer(fn, args, fallback, budgetMs, opts);
  try {
    const { callLocal } = await import('./localServer');
    return await callLocal<T>(fn, args);
  } catch (err) {
    console.warn(`[local] ${fn} failed:`, err);
    return fallback;
  }
}

// ── Game-specific calls (see root server.js) ────────────────────────────────
//
// Which calls are sent again after a lost answer (`resend`): reads; sets that leave the same
// state however often they land (a look, a nickname, cup bests, a best time); a race start (a
// second one replaces the first); a finish and a double (the server answers a repeat for the
// same race without paying again); a coin purchase (a repeat finds the entry already owned and
// charges nothing). Not sent again: the ad grant and the ticket use, the check-in, the mission
// swap and the daily-challenge time, each of which the server would do a second time or refuse.
// When one of those gets no answer the next read of the record says what really happened.
// The 100 VX pass is bought through the platform's own shop (shop.ts), not through here.

const SAFE: CallOptions = { resend: true };
/** The finish: a little more time, it does the most work on the server. */
const SETTLE: CallOptions = { resend: true, timeoutMs: 10000 };

export interface TimeRow {
  name: string;
  timeMs: number;
  characterId: string;
  difficulty: string;
  /** The look the time was set with, packed. Empty for rows written before the garage. */
  cos?: string;
  account?: string;
}
export interface TopTimes {
  rows: TimeRow[];
  myRank: number | null;
  myBest: number | null;
}
export interface SubmitResult {
  updated: boolean;
  rank: number | null;
  timeMs: number;
}
export interface Entitlements {
  /** Paid tier: the garage's patterns and effects, and every kart, forever. */
  premium: boolean;
  premiumRaces: number;
  nickname: string;
  /** Packed cosmetics string, opaque here; unpacked by src/core/cosmetics.ts. */
  cos: string;
  /** Best Grand Prix placing per cup id. */
  cups: Record<string, number>;
  /** Coin balance. Absent on a reply from a server older than the economy. */
  coins?: number;
  /** Ownership tokens, comma-joined: garage entries (`p:f`) and karts (`k:rosa`). */
  own?: string;
  /** Today's ledger (UTC day). */
  eco?: EcoDay;
  /** Lifetime experience; the level follows from it (core/economy `levelInfo`). */
  xp?: number;
  streak?: StreakView;
  missions?: MissionsView;
  /** First-session ladder counters. Absent on a reply from a server older than the ladder. */
  ladder?: LadderView;
}

export interface EcoDay {
  day: string;
  /** Races already paid for today; decides the rate of the next one. */
  races: number;
  /** Rewarded-ad doublings and mission swaps used today. */
  doubles?: number;
  swaps?: number;
}

/** The check-in record, as the server sees it today. */
export interface StreakView {
  /** Last day claimed (`YYYY-MM-DD`, UTC); '' before the first check-in. */
  last: string;
  /** Length of the current run. */
  n: number;
  /** Days checked in, ever. */
  total: number;
  /** Today is already claimed. */
  claimed: boolean;
  /** The run is broken by exactly one missed day: an ad can carry it on. */
  canRecover: boolean;
  /** Which day of the run today's claim would be (or is, once claimed). */
  next: number;
}

export interface MissionView {
  /** `drift`, `track:coral_coast`, `class:heavy` — see core/economy `parseMissionKey`. */
  key: string;
  tier: 0 | 1 | 2;
  target: number;
  progress: number;
  done: boolean;
  coins: number;
  xp: number;
}

export interface MissionsView {
  day: string;
  list: MissionView[];
  /** The all-three bonus has been paid. */
  bonus: boolean;
  bonusCoins: number;
  swapsLeft: number;
}

export interface AttendanceReply {
  ok: boolean;
  /** `claimed`: already done today. `choose`: a broken run, recover or restart. */
  reason?: 'claimed' | 'choose';
  coins: number;
  reward: number;
  streak: StreakView;
  unlocked: string[];
  own?: string;
}

export interface SwapReply {
  ok: boolean;
  reason?: 'unknown' | 'done' | 'limit';
  missions: MissionsView;
}

export interface DoubleReply {
  ok: boolean;
  reason?: 'no-race' | 'done' | 'limit' | 'nothing';
  coins: number;
  added: number;
  doublesLeft: number;
}

/** What `finishRace` answers. A refusal carries a reason instead of throwing. */
export interface RaceAward {
  ok: boolean;
  reason?: 'no-race' | 'bad-time' | 'too-fast' | 'bad-place';
  raceId?: string;
  /** Balance after this race. */
  coins: number;
  /** Coins by source: the race itself, missions it completed, levels it gained. */
  earned?: { race: number; missions?: number; levels?: number; total: number };
  /** Races paid for today, this one included. */
  races: number;
  /** Percent of the table this race was paid at: 100, 30 or 0. */
  rate?: number;
  /** Lifetime experience after this race, and how much of it this race added. */
  xp?: number;
  xpEarned?: number;
  level?: number;
  levelUps?: number;
  missions?: MissionsView;
  /** Mission keys this race completed. */
  completed?: string[];
  /** This race completed the third mission: the bonus was paid. */
  bonus?: boolean;
  /** Garage tokens this race awarded: level rewards and ladder rungs. */
  unlocked?: string[];
  /** The ladder after this race, and the circuits this finish opened (easiest first). */
  ladder?: LadderView;
  newTracks?: string[];
  /** This was an intro race (decided by the server when it began). */
  intro?: boolean;
  own?: string;
  /** Rewarded-ad doublings still available today (0 when the race paid nothing). */
  doublesLeft?: number;
}

/** What the race looked like from the driver's seat. Amounts are never part of it. */
export interface RaceReport {
  place: number;
  retired: boolean;
  /** Race clock at the player's finish (or retirement), ms. */
  timeMs: number;
  /** Mission counters (core/economy `RaceStats`); the server clamps each. */
  stats?: Record<string, number>;
  /** This was today's seeded challenge. */
  daily?: boolean;
  /** A team race, and the player's side won it. */
  teamWon?: boolean;
  /** This race was the last leg of a Grand Prix cup. */
  cupDone?: boolean;
}

export interface BuyReply {
  ok: boolean;
  reason?: 'unknown' | 'owned' | 'short' | 'earn';
  coins: number;
  own: string;
}

export function submitTime(
  trackId: string,
  timeMs: number,
  characterId: string,
  difficulty: string,
): Promise<SubmitResult | null> {
  return callServer<SubmitResult | null>('submitTime', [trackId, Math.floor(timeMs), characterId, difficulty], null, CONNECT_BUDGET_MS, SAFE);
}
export function fetchTopTimes(trackId: string, limit = 20): Promise<TopTimes | null> {
  // Records are often the first server call on a slow mobile network — give the connect more room.
  return callServer<TopTimes | null>('getTopTimes', [trackId, limit], null, 12000, SAFE);
}
export interface DailyTop {
  day: string;
  /** Today's attempt already spent. */
  used: boolean;
  myTimeMs: number;
  myRank: number | null;
  entries: number;
  rows: TimeRow[];
}
export interface DailyResult {
  accepted: boolean;
  day: string;
  timeMs: number;
  rank: number | null;
}

export function fetchDailyTop(limit = 20): Promise<DailyTop | null> {
  return callServer<DailyTop | null>('getDailyTop', [limit], null, 12000, SAFE);
}
export function submitDailyTime(timeMs: number, characterId: string): Promise<DailyResult | null> {
  return callServer<DailyResult | null>('submitDaily', [Math.floor(timeMs), characterId], null);
}

export function fetchEntitlements(): Promise<Entitlements | null> {
  return callBackend<Entitlements | null>('getMyEntitlements', [], null, 12000, SAFE);
}
export function serverGrantPremiumRaces(): Promise<{ granted: boolean; premiumRaces: number } | null> {
  return callBackend<{ granted: boolean; premiumRaces: number } | null>('grantPremiumRaces', [], null);
}
export function serverConsumePremiumRace(characterId: string): Promise<{ ok: boolean; premiumRaces: number } | null> {
  return callBackend<{ ok: boolean; premiumRaces: number } | null>('consumePremiumRace', [characterId], null);
}
export function serverSetNickname(name: string): Promise<{ nickname: string } | null> {
  return callBackend<{ nickname: string } | null>('setNickname', [name], null, CONNECT_BUDGET_MS, SAFE);
}
export function serverSetCosmetics(packed: string): Promise<{ cos: string } | null> {
  return callBackend<{ cos: string } | null>('setCosmetics', [packed], null, CONNECT_BUDGET_MS, SAFE);
}
export function serverSetCupProgress(progress: Record<string, number>): Promise<{ cups: Record<string, number> } | null> {
  return callBackend<{ cups: Record<string, number> } | null>('setCupProgress', [progress], null, CONNECT_BUDGET_MS, SAFE);
}

/** What a race is. Only a plain `race` can be one of a new account's intro races. */
export type RaceKind = 'race' | 'cup' | 'daily' | 'online';

export function serverBeginRace(
  trackId: string,
  characterId: string,
  difficulty: string,
  mode: string,
  kind: RaceKind = 'race',
): Promise<{ raceId: string; intro?: boolean } | null> {
  return callBackend<{ raceId: string; intro?: boolean } | null>('beginRace', [trackId, characterId, difficulty, mode, kind], null, CONNECT_BUDGET_MS, SAFE);
}
export function serverFinishRace(raceId: string, report: RaceReport): Promise<RaceAward | null> {
  return callBackend<RaceAward | null>('finishRace', [raceId, report], null, CONNECT_BUDGET_MS, SETTLE);
}
export function serverBuyCosmetic(token: string): Promise<BuyReply | null> {
  return callBackend<BuyReply | null>('buyCosmetic', [token], null, CONNECT_BUDGET_MS, SAFE);
}
export function serverBuyKart(characterId: string): Promise<BuyReply | null> {
  return callBackend<BuyReply | null>('buyKart', [characterId], null, CONNECT_BUDGET_MS, SAFE);
}
export function serverDoubleRaceCoins(raceId: string): Promise<DoubleReply | null> {
  return callBackend<DoubleReply | null>('doubleRaceCoins', [raceId], null, CONNECT_BUDGET_MS, SAFE);
}
export function serverClaimAttendance(recover?: boolean): Promise<AttendanceReply | null> {
  return callBackend<AttendanceReply | null>('claimAttendance', recover === undefined ? [] : [recover], null);
}
export function serverSwapMission(index: number): Promise<SwapReply | null> {
  return callBackend<SwapReply | null>('swapMission', [index], null);
}
