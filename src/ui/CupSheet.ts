/**
 * Grand Prix: what a cup is, before it starts (CGQA-73).
 *
 * The cup chips sit in a row of segmented controls (mode, difficulty) that only choose, so a
 * chip read as one more choice; pressing it started the cup there and then, without a word about
 * its circuits or how it is scored. A chip now opens this sheet: the cup's circuits in order,
 * the points by place, the difficulty it will run at, the best finish so far. Only its own start
 * button starts the cup. Back, Escape or a press on the dimmed backdrop close it.
 */
import type { CupDef } from '../core/cups';
import { POINTS_BY_PLACE } from '../core/teams';
import type { InputState, TrackDefinition } from '../core/types';
import { t } from '../core/i18n';
import { events } from '../core/events';
import { button, el } from './dom';
import { icon } from './icons';
import { buildTrackThumbnail } from './trackThumbnails';

type LocaleKey = Parameters<typeof t>[0];
const tk = (key: string): string => t(key as LocaleKey);

export class CupSheet {
  onStart: (() => void) | null = null;

  private readonly rootNode: HTMLElement;
  private readonly title: HTMLElement;
  private readonly blurb: HTMLElement;
  private readonly list: HTMLElement;
  private readonly rules: HTMLElement;
  private readonly best: HTMLElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly backBtn: HTMLButtonElement;
  /** Keyboard cursor: 0 the start button, 1 back. */
  private focus = 0;
  private visible = false;

  constructor(root: HTMLElement) {
    this.rootNode = el('div', 'cup-sheet hidden', undefined, root);
    const panel = el('div', 'panel cup-sheet-panel', undefined, this.rootNode);
    el('div', 'panel-kicker', t('cup.label'), panel);
    this.title = el('h2', 'panel-title cup-sheet-title', '', panel);
    this.blurb = el('div', 'cup-sheet-blurb', '', panel);
    this.list = el('ol', 'cup-sheet-tracks', undefined, panel);
    this.rules = el('div', 'cup-sheet-rules', undefined, panel);
    this.best = el('div', 'cup-sheet-best', '', panel);
    const actions = el('div', 'actions', undefined, panel);
    this.backBtn = button(t('menu.back'), 'ghost cup-back', () => this.close(), 'chevron-left');
    this.startBtn = button(t('cup.start'), 'primary cup-start', () => this.start(), 'flag');
    actions.append(this.backBtn, this.startBtn);
    this.backBtn.addEventListener('pointerenter', () => this.setFocus(1));
    this.startBtn.addEventListener('pointerenter', () => this.setFocus(0));
    // A press on the dimmed backdrop closes, like every other sheet in the game.
    this.rootNode.addEventListener('click', (ev) => {
      if (ev.target === this.rootNode) this.close();
    });
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /** `difficulty` is the label of the difficulty the cup will run at; `best` the best finish so far. */
  show(cup: CupDef, tracks: readonly TrackDefinition[], difficulty: string, best: number | undefined): void {
    this.title.textContent = tk(`cup.${cup.id}`);
    this.blurb.textContent = t('cup.blurb', { n: String(cup.trackIds.length) });
    this.list.replaceChildren();
    cup.trackIds.forEach((id, i) => {
      const def = tracks.find((tr) => tr.id === id);
      const row = el('li', 'cup-sheet-track', undefined, this.list);
      el('span', 'cup-sheet-n', String(i + 1), row);
      if (def) {
        const src = buildTrackThumbnail(def);
        const copy = src.cloneNode(false) as HTMLCanvasElement;
        copy.className = 'cup-sheet-thumb';
        copy.getContext('2d')?.drawImage(src, 0, 0);
        row.appendChild(copy);
      }
      el('span', 'cup-sheet-name', def ? def.name.toUpperCase() : id, row);
    });
    this.rules.replaceChildren();
    const points = el('div', 'cup-sheet-rule', undefined, this.rules);
    points.appendChild(icon('trophy'));
    el('span', '', t('cup.pointsRule', { list: POINTS_BY_PLACE.join(' · ') }), points);
    const diff = el('div', 'cup-sheet-rule', undefined, this.rules);
    diff.appendChild(icon('gear'));
    el('span', '', t('cup.runsAt', { d: difficulty }), diff);
    this.best.textContent = best ? t('cup.best', { place: String(best), n: String(cup.trackIds.length) }) : '';
    this.best.classList.toggle('hidden', !best);
    this.setFocus(0);
    this.rootNode.classList.remove('hidden');
    this.visible = true;
  }

  hide(): void {
    this.rootNode.classList.add('hidden');
    this.visible = false;
  }

  /** Keyboard / gamepad: left / right between start and back, confirm presses, back closes. */
  handleInput(input: InputState): void {
    if (!this.visible) return;
    if (input.menuLeft || input.menuRight) {
      this.setFocus(this.focus === 0 ? 1 : 0);
      events.emit('ui:move', {});
    } else if (input.confirm) {
      if (this.focus === 0) this.start();
      else this.close();
    } else if (input.back) {
      this.close();
    }
  }

  dispose(): void {
    this.rootNode.remove();
  }

  private setFocus(i: number): void {
    this.focus = i;
    this.startBtn.classList.toggle('focused', i === 0);
    this.backBtn.classList.toggle('focused', i === 1);
  }

  private start(): void {
    this.hide();
    this.onStart?.();
  }

  private close(): void {
    events.emit('ui:back', {});
    this.hide();
  }
}
