import { describe, expect, it } from 'vitest';
import serverSource from '../../../server.js?raw';
import { passContents } from './passContents';

// The garage says what the pass holds (CGQA-70); the server decides what it opens. Read the
// server's own tables and hold the two together.
function serverTables(): { COS_PRICES: Record<string, number[]>; EARN_ONLY: Set<string>; PREMIUM: Set<string> } {
  const factory = new Function('$global', '$sender', '$room', `${serverSource}\nreturn { COS_PRICES, EARN_ONLY, PREMIUM };`);
  return factory({}, { account: 'x' }, {});
}

describe('what the garage pass opens', () => {
  const pass = passContents();
  const server = serverTables();

  it('is every premium kart', () => {
    expect(pass.karts.map((k) => k.id).sort()).toEqual([...server.PREMIUM].sort());
    expect(pass.karts).toHaveLength(7);
  });

  it('is every paid garage entry the server does not keep earn-only', () => {
    const paid: string[] = [];
    for (const [short, row] of Object.entries(server.COS_PRICES)) {
      row.forEach((price, i) => {
        const token = `${short}:${i.toString(36)}`;
        if (price !== 0 && !server.EARN_ONLY.has(token)) paid.push(token);
      });
    }
    expect([...pass.items].sort()).toEqual(paid.sort());
    expect(pass.items).toHaveLength(73);
  });

  it('leaves out exactly the earn-only entries', () => {
    expect([...pass.excluded].sort()).toEqual([...server.EARN_ONLY].sort());
    expect(pass.excluded).toHaveLength(14);
  });

  it('counts by garage tab add up', () => {
    expect(pass.byField.reduce((n, f) => n + f.n, 0)).toBe(pass.items.length);
  });
});
