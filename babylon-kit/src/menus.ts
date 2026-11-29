// Menus that work with the mouse, the keyboard and the fingers:
// - pause menu (Esc / P / the pause button): resume, character, settings, controls;
// - character choice (first start and from the pause menu): the character turns on the spot;
// - weapon grid (Tab, or hold the "Arme" button): the game stops, tap a weapon (also the gun shop).
import { Vector3, UniversalCamera } from '@babylonjs/core';
import { CHARACTERS, WEAPONS, SETTINGS, CAMERA, QUALITY } from './config';
import { audioState } from './combat';
import { clearPressed, isDown } from './input';
import type { Player } from './player';
import { applyOutfit, loadOutfit, saveOutfit, partsOf, COLORS, type Outfit, type Part, type Accessory } from './outfit';

const $ = (id: string) => document.getElementById(id)!;
const BASE_SENS = { mouse: CAMERA.sensitivity, touch: CAMERA.touchSensitivity };

export class Menus {
  pauseOpen = false;
  wheelOpen = false;
  charselOpen = false;
  /** In the clothes shop: the character turns like in the character choice. */
  dressingOpen = false;
  /** The 3D world stops while one of these is open. */
  get paused(): boolean { return this.pauseOpen || this.wheelOpen; }

  private charIndex = Math.max(0, Math.min(CHARACTERS.length - 1, Number(SETTINGS.get('character', '0')) || 0));
  private loadToken = 0;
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
      if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat && !this.charselOpen && !this.dressingOpen && !this.wheelOpen && $('bigmap').hidden && $('minigame').hidden) {
        this.pauseOpen ? this.closePause() : this.openPause();
      }
      if (e.code === 'Tab') { e.preventDefault(); if (e.repeat || this.charselOpen || this.dressingOpen) return; if (this.wheelOpen) this.closeWheel(); else if (!this.paused && this.canDrive()) this.openWheel(); }
    });

    // character choice
    $('cs-prev').addEventListener('click', () => this.pickCharacter(this.charIndex - 1));
    $('cs-next').addEventListener('click', () => this.pickCharacter(this.charIndex + 1));
    $('cs-ok').addEventListener('click', () => this.closeCharsel());
    $('dr-ok').addEventListener('click', () => this.closeDressing());
    $('cs-name').textContent = CHARACTERS[this.charIndex].name;

    // weapon grid: a card (picture, name, ammo) per weapon, 3 per row, 2 rows, swipe sideways for more
    const grid = $('w-grid');
    WEAPONS.forEach((w, i) => {
      const b = document.createElement('button');
      b.className = 'w-card';
      b.dataset.w = String(i);
      b.innerHTML = (w.model ? `<img src="ui/weapons/${w.id}.webp" alt="" draggable="false">` : '<span class="w-fist">✊</span>') + `<b>${w.name}</b><small></small>`;
      b.addEventListener('click', () => this.pick(i));
      grid.appendChild(b);
    });
    $('w-close').addEventListener('click', () => this.closeWheel());
    // a tap on the dark background closes it (not the finger that opened it, lifted just after)
    $('wheel').addEventListener('click', (e) => { if (e.target === $('wheel') && performance.now() - this.openedAt > 600) this.closeWheel(); });
    $('w-prev').addEventListener('click', () => grid.scrollBy({ left: -grid.clientWidth, behavior: 'smooth' }));
    $('w-next').addEventListener('click', () => grid.scrollBy({ left: grid.clientWidth, behavior: 'smooth' }));
    addEventListener('keyup', (e) => { if (e.code === 'Escape' && this.wheelOpen) this.closeWheel(); });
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

  // ------------------------------------------------------------ clothes shop

  private outfit: Outfit = loadOutfit('');

  openDressing(): void {
    if (!this.canDrive()) return;
    this.dressingOpen = true;
    document.exitPointerLock?.();
    this.outfit = loadOutfit(this.player.modelUrl);
    this.buildDressing();
    $('dressing').hidden = false;
    document.body.classList.add('in-charsel');
  }

  private closeDressing(): void {
    this.dressingOpen = false;
    $('dressing').hidden = true;
    document.body.classList.remove('in-charsel');
    saveOutfit(this.player.modelUrl, this.outfit);
    clearPressed();
  }

  private buildDressing(): void {
    const rows = $('dr-rows');
    rows.innerHTML = '';
    const o = this.outfit;
    const wear = () => applyOutfit(this.player.model.body.getScene(), this.player.model, o);
    const row = (title: string, items: { label: string; color?: string; on: boolean; pick: () => void }[]) => {
      const r = document.createElement('div'); r.className = 'dr-row';
      const b = document.createElement('b'); b.textContent = title; r.appendChild(b);
      const sw = document.createElement('div'); sw.className = 'dr-sw';
      for (const it of items) {
        const btn = document.createElement('button');
        if (it.color) btn.style.background = it.color; else { btn.textContent = it.label; btn.classList.add('wide'); }
        btn.title = it.label;
        btn.classList.toggle('on', it.on);
        btn.addEventListener('click', () => { it.pick(); wear(); this.buildDressing(); });
        sw.appendChild(btn);
      }
      r.appendChild(sw); rows.appendChild(r);
    };
    const names: Record<Part, string> = { top: 'Haut', pants: 'Pantalon', shoes: 'Chaussures' };
    const parts = partsOf(this.player.model);
    for (const p of parts) row(names[p], COLORS.map((c) => ({ label: c ? c : 'Origine', color: c || undefined, on: o[p] === c, pick: () => { o[p] = c; } })));
    if (!parts.length) {
      const n = document.createElement('div'); n.className = 'dr-note';
      n.textContent = 'Ses habits sont dessinés sur le modèle : ici on change seulement les accessoires.';
      rows.appendChild(n);
    }
    const accs: [Accessory, string][] = [['none', 'Rien'], ['cap', '🧢 Casquette'], ['hat', '🎩 Chapeau'], ['glasses', '🕶️ Lunettes'], ['capGlasses', '🧢+🕶️']];
    row('Accessoire', accs.map(([a, l]) => ({ label: l, on: o.acc === a, pick: () => { o.acc = a; } })));
    if (o.acc === 'cap' || o.acc === 'hat' || o.acc === 'capGlasses') row('Couleur de l\'accessoire', COLORS.filter(Boolean).map((c) => ({ label: c, color: c, on: o.accColor === c, pick: () => { o.accColor = c; } })));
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
    // in the clothes shop the panel is on the right (landscape) or at the bottom (portrait): the character moves aside
    const side = this.dressingOpen && !portrait ? 0.75 : 0, low = this.dressingOpen && portrait ? -0.55 : 0;
    this.cam.position.set(f.x + side, f.y + (portrait ? 1.25 : 1.35) + low, f.z - (portrait ? 3.6 : 2.9));
    this.cam.setTarget(new Vector3(f.x + side, f.y + (portrait ? 0.85 : 1.0) + low, f.z));
  }

  // ------------------------------------------------------------ weapon wheel

  /** Each physics step: X tapped = next weapon, X held = wheel. */
  step(dt: number): void {
    if (this.paused || this.charselOpen || this.dressingOpen) return;
    if (isDown('KeyX')) {
      this.xHeld += dt;
      if (this.xHeld > 0.3 && this.canDrive()) this.openWheel();
    } else {
      if (this.xHeld > 0 && this.xHeld <= 0.3) this.player.selectWeapon(this.player.weaponIndex + 1);
      this.xHeld = 0;
    }
  }

  /** shop = the gun shop counter: every weapon, a tap takes it (and fills its ammo). */
  private shop = false;
  private openedAt = 0;
  onShopTake: (name: string, had: boolean) => void = () => {};

  openWheel(shop = false): void {
    if (this.wheelOpen) return;
    this.wheelOpen = true;
    this.openedAt = performance.now();
    this.shop = shop;
    this.xHeld = 0;
    document.exitPointerLock?.();
    $('w-title').textContent = shop ? 'Armurerie : touche une arme pour la prendre' : 'Tes armes';
    this.refreshCards();
    $('wheel').hidden = false;
    $('w-grid').scrollLeft = 0;
  }

  private refreshCards(): void {
    const p = this.player;
    document.querySelectorAll<HTMLElement>('.w-card').forEach((el) => {
      const i = Number(el.dataset.w), w = WEAPONS[i], a = p.ammo[i];
      const owned = p.owned.has(w.id);
      el.hidden = this.shop ? !w.model : !owned; // the shop sells everything but the fists
      el.classList.toggle('on', !this.shop && i === p.weaponIndex);
      el.classList.toggle('owned', this.shop && owned);
      el.querySelector('small')!.textContent = this.shop
        ? (owned ? 'Recharger' : 'Prendre')
        : w.model && !w.melee ? `${a.mag} / ${a.reserve}` : '';
    });
  }

  private pick(i: number): void {
    if (this.shop) {
      const w = WEAPONS[i], had = this.player.owned.has(w.id);
      this.player.giveWeapon(w.id);
      this.onShopTake(w.name, had);
      $('w-title').textContent = had ? `${w.name} : munitions pleines` : `${w.name} ajouté !`;
      this.refreshCards();
      return;
    }
    this.player.selectWeapon(i);
    this.closeWheel();
  }

  private closeWheel(): void {
    if (!this.wheelOpen) return;
    this.wheelOpen = false;
    $('wheel').hidden = true;
    clearPressed();
  }
}
