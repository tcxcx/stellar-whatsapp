/** Plays one scene in a loop, or holds the moment given by `?at=`. */
const asked = new URLSearchParams(location.search);
const { draw, LENGTH } =
  asked.get('scene') === 'split' ? await import('./split') : await import('./nearby');

const still = asked.get('at');
if (still) draw(Number(still));
else {
  const began = performance.now();
  const loop = () => {
    draw(((performance.now() - began) / 1000) % LENGTH);
    requestAnimationFrame(loop);
  };
  loop();
}
Object.assign(globalThis, { draw });
