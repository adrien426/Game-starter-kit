// Mini-games: a whole other game opened full screen over the city (the football
// game Fc27 at the stadium). The city is paused meanwhile; the "Retour à la
// ville" button closes it and frees its memory.

let onClose: (() => void) | null = null;

export function miniGameOpen(): boolean {
  return onClose !== null;
}

export function openMiniGame(url: string, closed: () => void): void {
  if (onClose) return;
  onClose = closed;
  document.exitPointerLock?.();
  const box = document.getElementById('minigame')!;
  const frame = document.getElementById('minigame-frame') as HTMLIFrameElement;
  frame.src = url;
  box.hidden = false;
  frame.focus();
}

export function closeMiniGame(): void {
  if (!onClose) return;
  const box = document.getElementById('minigame')!;
  const frame = document.getElementById('minigame-frame') as HTMLIFrameElement;
  frame.src = 'about:blank'; // stops the game, frees its memory
  box.hidden = true;
  const cb = onClose;
  onClose = null;
  cb();
}

export function initMiniGame(): void {
  document.getElementById('minigame-quit')!.addEventListener('click', closeMiniGame);
  // the game's own "Retour à la ville" buttons (end of the match, pause)
  addEventListener('message', (e) => { if (e.data === 'kit:quit') closeMiniGame(); });
}
