/**
 * The garage pass, said out in the garage (CGQA-70).
 *
 * The garage offered "UNLOCK GARAGE · 100 VX" and nothing about what that meant; the one place
 * that said it was the sheet of a locked premium kart, under another name ("garage pass"). The
 * garage's pass button now opens this sheet first: the premium karts, how many garage entries in
 * each tab, that it is one purchase and for good, and what it does not open. The purchase is the
 * sheet's own button. Verse8 / ONE store edition only: the CrazyGames edition sells no pass and
 * never builds this.
 */
import { t } from '../../core/i18n';
import { button, el } from '../dom';
import { icon } from '../icons';
import { passContents } from './passContents';

type LocaleKey = Parameters<typeof t>[0];
const tk = (key: string): string => t(key as LocaleKey);

export class PassSheet {
  onBuy: (() => void) | null = null;
  onClose: (() => void) | null = null;

  private readonly rootNode: HTMLElement;
  private readonly buyBtn: HTMLButtonElement;
  private readonly ownedChip: HTMLElement;
  private visible = false;

  constructor(root: HTMLElement) {
    const pass = passContents();
    this.rootNode = el('div', 'buy-sheet pass-sheet hidden', undefined, root);
    const panel = el('div', 'panel buy-panel pass-panel', undefined, this.rootNode);
    const head = el('div', 'buy-head', undefined, panel);
    el('div', 'panel-kicker', t('pass.title'), head);
    this.ownedChip = el('span', 'chip pass-owned', t('garage.owned'), head);
    el('p', 'pass-lead', t('pass.lead'), panel);
    const list = el('ul', 'pass-list', undefined, panel);
    const line = (iconName: Parameters<typeof icon>[0], main: string, sub?: string, cls = ''): void => {
      const li = el('li', `pass-line${cls ? ` ${cls}` : ''}`, undefined, list);
      li.appendChild(icon(iconName));
      const text = el('div', 'pass-text', undefined, li);
      el('span', 'pass-main', main, text);
      if (sub) el('span', 'pass-sub', sub, text);
    };
    // No break inside a name ("Zorp Orbit"), only between them.
    const nb = (s: string): string => s.replace(/ /g, '\u00a0');
    line('star', t('pass.karts', { n: pass.karts.length }), pass.karts.map((k) => nb(k.name)).join(' · '));
    line(
      'spray',
      t('pass.items', { n: pass.items.length }),
      pass.byField.map((f) => nb(`${tk(`garage.tab.${f.field}`)} ${f.n}`)).join(' · '),
    );
    line('check', t('pass.forever'));
    line('lock', t('pass.excluded', { n: pass.excluded.length }), undefined, 'excluded');
    const actions = el('div', 'actions column', undefined, panel);
    this.buyBtn = button(t('pass.buy'), 'primary pass-buy', () => this.onBuy?.(), 'cart');
    actions.append(this.buyBtn, button(t('buy.close'), 'ghost pass-close', () => this.onClose?.()));
    // A press on the dimmed backdrop closes, like every other sheet in the game.
    this.rootNode.addEventListener('click', (ev) => {
      if (ev.target === this.rootNode) this.onClose?.();
    });
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /** `owned`: the account has the pass already. The sheet then only says what it holds. */
  show(owned: boolean): void {
    this.buyBtn.classList.toggle('hidden', owned);
    this.ownedChip.classList.toggle('hidden', !owned);
    this.rootNode.classList.remove('hidden');
    this.visible = true;
  }

  hide(): void {
    this.rootNode.classList.add('hidden');
    this.visible = false;
  }
}
