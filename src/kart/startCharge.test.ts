// @vitest-environment jsdom
/**
 * The rocket start charges on the start grid and nowhere else (CGQA-75).
 *
 * A respawn freezes the kart too. The charge used to count any frozen kart with the throttle down,
 * so a player who kept it down through a respawn got the start gauge, the revving and, past the
 * stall point, the "engine stall" banner, all for a start that was not coming.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { Kart } from './Kart';
import { getCharacter } from './roster';
import { FakeTrack } from '../net/FakeTrack';
import { createEmptyInput } from '../core/types';
import { FIXED_DT } from '../core/constants';
import { events } from '../core/events';
import { BALANCE as B } from '../core/balance';

function kartOnTrack(): { kart: Kart; track: FakeTrack } {
  const track = new FakeTrack(2000, 8);
  const kart = new Kart(0, getCharacter('zippy'), true);
  const slot = track.startGrid[0];
  kart.resetTo(slot.position, slot.quaternion);
  return { kart, track };
}

function hold(kart: Kart, track: FakeTrack, seconds: number): void {
  kart.setInput({ ...createEmptyInput(), throttle: 1 });
  for (let t = 0; t < seconds; t += FIXED_DT) kart.update(FIXED_DT, track, []);
}

describe('start charge', () => {
  const stalls: number[] = [];
  const off = events.on('kart:startOvercharge', (e) => stalls.push(e.kartId));
  afterEach(() => {
    stalls.length = 0;
  });
  afterAll(() => off());

  it('on the grid the throttle charges the start, and past the stall point says so once', () => {
    const { kart, track } = kartOnTrack();
    kart.setFrozen(true);
    expect(kart.state.onGrid).toBe(true);
    hold(kart, track, 1);
    expect(kart.state.startCharge).toBeGreaterThan(0.95);
    hold(kart, track, B.race.startSpinoutHold);
    expect(stalls).toEqual([0]);
  });

  it('held for a respawn the throttle charges nothing and stalls nothing', () => {
    const { kart, track } = kartOnTrack();
    kart.setFrozen(true, false);
    expect(kart.state.isFrozen).toBe(true);
    expect(kart.state.onGrid).toBe(false);
    hold(kart, track, B.race.startSpinoutHold + 1.5);
    expect(kart.state.startCharge).toBe(0);
    expect(stalls).toEqual([]);
  });

  it('a respawn hold after a race start is not the grid, and release clears it', () => {
    const { kart, track } = kartOnTrack();
    kart.setFrozen(true);
    hold(kart, track, 0.5);
    kart.setFrozen(false);
    expect(kart.state.onGrid).toBe(false);
    expect(kart.state.startCharge).toBe(0);
    kart.setFrozen(true, false);
    hold(kart, track, 3);
    expect(kart.state.startCharge).toBe(0);
    expect(stalls).toEqual([]);
  });
});
