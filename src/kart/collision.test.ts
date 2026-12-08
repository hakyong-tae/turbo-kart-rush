// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { FIXED_DT } from '../core/constants';
import { createEmptyInput } from '../core/types';
import { FakeTrack } from '../net/FakeTrack';
import { Kart } from './Kart';
import { getCharacter } from './roster';

/**
 * CGQA-77: a kart both shrunk and under a star, bumping a full-size kart, made each kart's share
 * of the push 0 / 0. Both positions went NaN, the sound of the hit threw, and once the player's
 * kart was one of them the camera followed it to NaN and the screen went white for good.
 */
function pair(starShrunkId: 0 | 1): { a: Kart; b: Kart; track: FakeTrack } {
  const track = new FakeTrack(600, 8);
  const a = new Kart(0, getCharacter('max'), true);
  const b = new Kart(1, getCharacter('max'), false);
  const slot = track.startGrid[0];
  a.resetTo(slot.position, slot.quaternion);
  b.resetTo(slot.position, slot.quaternion);
  b.state.position.x += 0.4; // overlapping
  const odd = starShrunkId === 0 ? a : b;
  odd.applyShrink(5);
  odd.applyStar(5);
  return { a, b, track };
}

describe('a shrunk kart under a star bumping a full-size one', () => {
  it.each([0, 1] as const)('keeps every position a number (odd kart id %i)', (id) => {
    const { a, b, track } = pair(id);
    a.setInput({ ...createEmptyInput(), throttle: 1 });
    b.setInput(createEmptyInput());
    for (let i = 0; i < 10; i++) {
      a.update(FIXED_DT, track, [a, b]);
      b.update(FIXED_DT, track, [a, b]);
    }
    for (const k of [a, b]) {
      expect(Number.isFinite(k.state.position.x)).toBe(true);
      expect(Number.isFinite(k.state.position.z)).toBe(true);
      expect(Number.isFinite(k.state.velocity.x)).toBe(true);
    }
  });

  it('the star wins: the star kart is not pushed, the other one is', () => {
    const { a, b, track } = pair(0);
    const ax = a.state.position.x;
    const bx = b.state.position.x;
    a.update(FIXED_DT, track, [a, b]);
    expect(Math.abs(b.state.position.x - bx)).toBeGreaterThan(Math.abs(a.state.position.x - ax));
  });
});
