import '@fontsource-variable/fraunces/full.css';
import '@fontsource-variable/fraunces/full-italic.css';
import '@fontsource-variable/outfit';
import './ui/styles.css';
import { Game } from './game';

const boot = document.getElementById('boot')!;

function fail(message: string): void {
  boot.innerHTML = `<div><p class="err">${message}</p></div>`;
}

// Let the loading screen paint before the (synchronous) world build. A timer is used rather
// than requestAnimationFrame so the game still boots when the tab is opened in the background.
setTimeout(() => {
  try {
    const canvas = document.getElementById('game') as HTMLCanvasElement;
    const game = new Game(canvas, document.getElementById('ui')!);
    (window as unknown as { __bee: unknown }).__bee = game.debug;
    boot.classList.add('done');
    setTimeout(() => boot.remove(), 900);
  } catch (err) {
    console.error(err);
    fail(`The garden could not start: ${(err as Error).message}. This game needs a browser with WebGL 2 enabled.`);
  }
}, 60);
