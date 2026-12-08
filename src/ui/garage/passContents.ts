/**
 * What the 100 VX garage pass opens, counted from the same tables the server judges by.
 *
 * The server (`_owns` in server.js) treats an account with the pass as owning every premium kart
 * and every garage entry that is not earn-only. Earn-only entries (level rewards, check-in
 * rewards, the coin-only shelf: `EARN_ONLY` there, `entry.earn` here) are the ones it does not
 * open. Free entries need no pass. So the pass is: every premium kart, and every paid entry that
 * is not earn-only. `passContents.test.ts` holds this against server.js.
 */
import { paidCosmetics, type CosmeticField } from '../../core/cosmetics';
import { CHARACTERS } from '../../kart/roster';

export interface PassContents {
  /** The premium karts, in roster order. */
  karts: readonly { id: string; name: string }[];
  /** Garage entries the pass opens: tokens, and how many in each field (garage tab). */
  items: readonly string[];
  byField: readonly { field: CosmeticField; n: number }[];
  /** Paid entries the pass does not open: earned by level or check-ins, or coins only. */
  excluded: readonly string[];
}

export function passContents(): PassContents {
  const paid = paidCosmetics();
  const items = paid.filter((p) => !p.entry.earn);
  const byField: { field: CosmeticField; n: number }[] = [];
  for (const p of items) {
    const row = byField.find((r) => r.field === p.field);
    if (row) row.n++;
    else byField.push({ field: p.field, n: 1 });
  }
  return {
    karts: CHARACTERS.filter((c) => c.premium).map((c) => ({ id: c.id, name: c.name })),
    items: items.map((p) => p.token),
    byField,
    excluded: paid.filter((p) => p.entry.earn).map((p) => p.token),
  };
}
