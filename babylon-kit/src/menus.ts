// Menus that work with the mouse, the keyboard and the fingers:
// - pause menu (Esc / P / the pause button): resume, character, settings, controls;
// - character choice (first start and from the pause menu): the character turns on the spot;
// - weapon wheel (hold Tab, or hold the "Arme" button): the game stops, pick a weapon.
import { Vector3, UniversalCamera } from '@babylonjs/core';
import { CHARACTERS, WEAPONS, SETTINGS, CAMERA, QUALITY } from './config';
import { audioState } from './combat';
import { clearPressed, isDown } from './input';
import type { Player } from './player';

const $ = (id: string) => document.getElementById(id)!;
const BASE_SENS = { mouse: CAMERA.sensitivity, touch: CAMERA.touchSensitivity };

export class Menus {
  pauseOpen = false;
  wheelOpen = false;
  charselOpen = false;
  /** The 3D world stops while one of these is open. */
  get paused(): boolean { return this.pauseOpen || this.wheelOpen; }

  private charIndex = Math.max(0, Math.min(CHARACTERS.length - 1, Number(SETTINGS.get('character', '0')) || 0));
  private loadToken = 0;
  private hovered = -1;
  private xHeld = 0;
  private spin = 0;

  constructor(private player: Player, private cam: UniversalCamera, private canDrive: () => boolean) {
    this.applySensitivity(Number(SETTINGS.get('sens', '1')) || 1);
    // pause menu
    $('btn-pause').addEventListener('click', () => this.openPause());
    $('p-resume').addEventListener('click', () => this.closePause());
    $('p-char').addEventListener('click', () => { this.closePause(); this.openCharsel(); });
    $('p-help').addEventListener('click', () => { $('help').hidden = false; });
    document.querySelectorAll<HTMLButtonElement>('#pause [data-q]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.q === QUALITY) return;
      SETTINGS.set('quality', b.dataset.q!);
      location.search = ''; // reload with the new quality (drops any ?quality=)
    }));
    document.querySelectorAll<HTMLButtonElement>('#pause [data-s]').forEach((b) => b.addEventListener('click', () => {
      audioState.muted = b.dataset.s === 'off';
      SETTINGS.set('sound', b.dataset.s!);
      this.refreshPause();
    }));
    const sens = $('p-sens') as HTMLInputElement;
    sens.value = SETTINGS.get('sens', '1');
    sens.addEventListener('input', () => { this.applySensitivity(Number(sens.value)); SETTINGS.set('sens', sens.value); });
    addEventListener('keydown', (e) => {
      if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat && !this.charselOpen && !this.wheelOpen && $('bigmap').hidden && $('minigame').hidden) {
        this.pauseOpen ? this.closePause() : this.openPause();
      }
      if (e.code === 'Tab') { e.preventDefault(); if (!e.repeat && !this.paused && !this.charselOpen && this.canDrive()) this.openWheel(); }
    });

    // character choice
    $('cs-prev').addEventListener('click', () => this.pickCharacter(this.charIndex - 1));
    $('cs-next').addEventListener('click', () => this.pickCharacter(this.charIndex + 1));
    $('cs-ok').addEventListener('click', () => this.closeCharsel());
    $('cs-name').textContent = CHARACTERS[this.charIndex].name;

    // weapon wheel: one slice per weapon, around a circle
    const ring = $('wheel-ring');
    WEAPONS.forEach((w, i) => {
      const b = document.createElement('button');
      b.className = 'w-item';
      b.dataset.w = String(i);
      b.innerHTML = `<span class="w-icon">${w.melee ? '🗡' : w.model ? (w.twoHands ? '︻╦╤─' : '▄︻') : '✊'}</span><b>${w.name}</b><small></small>`;
      b.addEventListener('click', () => { this.hovered = i; this.closeWheel(true); });
      ring.appendChild(b);
    });
    addEventListener('pointermove', (e) => {
      if (!this.wheelOpen) return;
      const el = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('.w-item');
      this.hover(el ? Number(el.dataset.w) : -1);
    });
    // releasing the finger (held "Arme" button) or Tab picks the weapon under the pointer
    addEventListener('pointerup', (e) => { if (this.wheelOpen && e.pointerType !== 'mouse') this.closeWheel(true); });
    addEventListener('keyup', (e) => { if (this.wheelOpen && e.code === 'Tab') this.closeWheel(true); });
    $('wheel').addEventListener('click', (e) => { if (e.target === $('wheel')) this.closeWheel(false); });
  }

  get characterUrl(): string { return CHARACTERS[this.charIndex].url; }
  get firstStart(): boolean { return SETTINGS.get('character', '') === ''; }

  private applySensitivity(f: number): void {
    CAMERA.sensitivity = BASE_SENS.mouse * f;
    CAMERA.touchSensitivity = BASE_SENS.touch * f;
  }

  // ------------------------------------------------------------ pause

  openPause(): void {
    if (this.pauseOpen) return;
    this.pauseOpen = true;
    document.exitPointerLock?.();
    this.refreshPause();
    $('pause').hidden = false;
  }

  closePause(): void {
    this.pauseOpen = false;
    $('pause').hidden = true;
    clearPressed();
  }

  private refreshPause(): void {
    document.querySelectorAll<HTMLButtonElement>('#pause [data-q]').forEach((b) => b.classList.toggle('on', b.dataset.q === QUALITY));
    const snd = audioState.muted ? 'off' : 'on';
    document.querySelectorAll<HTMLButtonElement>('#pause [data-s]').forEach((b) => b.classList.toggle('on', b.dataset.s === snd));
    ($('p-char') as HTMLButtonElement).disabled = !this.canDrive();
  }

  // ------------------------------------------------------------ character

  openCharsel(): void {
    if (!this.canDrive()) return; // on foot only
    this.charselOpen = true;
    this.spin = 0;
    document.exitPointerLock?.();
    $('charsel').hidden = false;
    document.body.classList.add('in-charsel');
  }

  private closeCharsel(): void {
    this.charselOpen = false;
    $('charsel').hidden = true;
    document.body.classList.remove('in-charsel');
    SETTINGS.set('character', String(this.charIndex));
    clearPressed();
  }

  private async pickCharacter(i: number): Promise<void> {
    this.charIndex = (i + CHARACTERS.length) % CHARACTERS.length;
    const c = CHARACTERS[this.charIndex];
    $('cs-name').textContent = c.name;
    const token = ++this.loadToken;
    $('charsel').classList.add('loading');
    await this.player.setModel(c.url, () => token === this.loadToken);
    if (token === this.loadToken) $('charsel').classList.remove('loading');
  }

  /** While choosing: the character turns slowly in front of the camera. */
  renderCharsel(dt: number): void {
    const p = this.player;
    this.spin += dt;
    p.yaw += dt * 0.7;
    p.syncBody();
    p.anim.play('Idle');
    const f = p.feet;
    const portrait = innerHeight > innerWidth;
    this.cam.position.set(f.x, f.y + (portrait ? 1.25 : 1.35), f.z - (portrait ? 3.6 : 2.9));
    this.cam.setTarget(new Vector3(f.x, f.y + (portrait ? 0.85 : 1.0), f.z));
  }

  // ------------------------------------------------------------ weapon wheel

  /** Each physics step: X tapped = next weapon, X held = wheel. */
  step(dt: number): void {
    if (this.paused || this.charselOpen) return;
    if (isDown('KeyX')) {
      this.xHeld += dt;
      if (this.xHeld > 0.3 && this.canDrive()) this.openWheel();
    } else {
      if (this.xHeld > 0 && this.xHeld <= 0.3) this.player.selectWeapon(this.player.weaponIndex + 1);
      this.xHeld = 0;
    }
  }

  private openWheel(): void {
    if (this.wheelOpen) return;
    this.wheelOpen = true;
    this.xHeld = 0;
    document.exitPointerLock?.();
    // only the weapons we have, spread around the circle
    const owned = this.player.ownedIndexes;
    const r = owned.length > 6 ? 38 : 34;
    document.querySelectorAll<HTMLElement>('.w-item').forEach((el) => {
      const i = Number(el.dataset.w), w = WEAPONS[i], a = this.player.ammo[i];
      const k = owned.indexOf(i);
      el.hidden = k < 0;
      if (k < 0) return;
      const ang = -Math.PI / 2 + (k / owned.length) * Math.PI * 2;
      el.style.left = `${50 + Math.cos(ang) * r}%`;
      el.style.top = `${50 + Math.sin(ang) * r}%`;
      el.classList.toggle('small', owned.length > 6);
      el.querySelector('small')!.textContent = w.model && !w.melee ? `${a.mag} / ${a.reserve}` : '';
    });
    this.hover(this.player.weaponIndex);
    $('wheel').hidden = false;
  }

  private hover(i: number): void {
    this.hovered = i;
    document.querySelectorAll<HTMLElement>('.w-item').forEach((el) => el.classList.toggle('on', Number(el.dataset.w) === i));
    $('w-label').textContent = i >= 0 ? WEAPONS[i].name : '';
  }

  private closeWheel(pick: boolean): void {
    if (!this.wheelOpen) return;
    if (pick && this.hovered >= 0) this.player.selectWeapon(this.hovered);
    this.wheelOpen = false;
    $('wheel').hidden = true;
    clearPressed();
  }
}
