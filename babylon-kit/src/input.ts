// Keyboard (physical keys: ZQSD on AZERTY = WASD on QWERTY), mouse, touch.

const down = new Set<string>();
const pressed = new Set<string>(); // keys pressed since the last consume()

export const look = { dx: 0, dy: 0, wheel: 0, lastMove: 0 };
const stick = { x: 0, y: 0 };

export function isDown(code: string): boolean {
  return down.has(code);
}

/** True once per key press. */
export function wasPressed(code: string): boolean {
  if (!pressed.has(code)) return false;
  pressed.delete(code);
  return true;
}

/** Forgets the keys pressed so far (e.g. Space used as hand brake must not jump after leaving the car). */
export function clearPressed(): void {
  pressed.clear();
}

/** Movement axes: x = right, y = forward, each -1..1. */
export function moveAxes(): { x: number; y: number } {
  let x = stick.x, y = stick.y;
  if (down.has('KeyW') || down.has('ArrowUp')) y += 1;
  if (down.has('KeyS') || down.has('ArrowDown')) y -= 1;
  if (down.has('KeyD') || down.has('ArrowRight')) x += 1;
  if (down.has('KeyA') || down.has('ArrowLeft')) x -= 1;
  const l = Math.hypot(x, y);
  if (l > 1) { x /= l; y /= l; }
  return { x, y };
}

export function sprint(): boolean {
  return down.has('ShiftLeft') || down.has('ShiftRight');
}

/** Returns and resets the accumulated look delta. */
export function consumeLook(): { dx: number; dy: number; wheel: number } {
  const r = { dx: look.dx, dy: look.dy, wheel: look.wheel };
  look.dx = look.dy = look.wheel = 0;
  return r;
}

export function initInput(canvas: HTMLCanvasElement): void {
  // test hooks (automated browser tests cannot capture the mouse)
  (window as any).__press = (code: string) => { pressed.add(code); };
  (window as any).__hold = (code: string, on: boolean) => { if (on) { down.add(code); pressed.add(code); } else down.delete(code); };
  addEventListener('keydown', (e) => {
    if (e.repeat) return;
    down.add(e.code);
    pressed.add(e.code);
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
  });
  addEventListener('keyup', (e) => down.delete(e.code));
  addEventListener('blur', () => down.clear());

  // Mouse: click captures the pointer, then the mouse turns the camera
  const coarse = matchMedia('(pointer: coarse)').matches;
  if (!coarse) canvas.addEventListener('click', () => canvas.requestPointerLock?.());
  // mouse buttons become keys 'Mouse0' (left: fire / punch) and 'Mouse2' (right: aim)
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  addEventListener('mousedown', (e) => {
    if (document.pointerLockElement !== canvas) return; // the first click only captures the mouse
    down.add('Mouse' + e.button);
    pressed.add('Mouse' + e.button);
  });
  addEventListener('mouseup', (e) => down.delete('Mouse' + e.button));
  addEventListener('mousemove', (e) => {
    if (document.pointerLockElement !== canvas) return;
    look.dx += e.movementX;
    look.dy += e.movementY;
    look.lastMove = performance.now();
  });
  addEventListener('wheel', (e) => { look.wheel += Math.sign(e.deltaY); }, { passive: true });

  // Touch: drag on the canvas turns the camera
  const drags = new Map<number, { x: number; y: number }>();
  canvas.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') drags.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
  canvas.addEventListener('pointermove', (e) => {
    const p = drags.get(e.pointerId);
    if (!p) return;
    look.dx += (e.clientX - p.x) * 2.4;
    look.dy += (e.clientY - p.y) * 2.4;
    look.lastMove = performance.now();
    p.x = e.clientX; p.y = e.clientY;
  });
  const end = (e: PointerEvent) => drags.delete(e.pointerId);
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  // Touch joystick
  const base = document.querySelector<HTMLElement>('.stick');
  const knob = document.querySelector<HTMLElement>('.knob');
  if (base && knob) {
    let id = -1;
    const move = (e: PointerEvent) => {
      const r = base.getBoundingClientRect();
      const R = r.width / 2;
      let x = (e.clientX - r.left - R) / R, y = (e.clientY - r.top - R) / R;
      const l = Math.hypot(x, y);
      if (l > 1) { x /= l; y /= l; }
      stick.x = x; stick.y = -y;
      knob.style.transform = `translate(${x * R * 0.6}px, ${y * R * 0.6}px)`;
    };
    base.addEventListener('pointerdown', (e) => { id = e.pointerId; base.setPointerCapture(id); move(e); });
    base.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
    const release = () => { id = -1; stick.x = stick.y = 0; knob.style.transform = ''; };
    base.addEventListener('pointerup', release);
    base.addEventListener('pointercancel', release);
  }

  // Touch buttons simulate keys
  document.querySelectorAll<HTMLButtonElement>('#touch [data-key]').forEach((b) => {
    const code = b.dataset.key!;
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); down.add(code); pressed.add(code); b.classList.add('on'); });
    const up = () => { down.delete(code); b.classList.remove('on'); };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('pointerleave', up);
  });
}
