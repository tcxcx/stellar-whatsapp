# Pasillo launch film

A 2 min 10 s film for Stellar Hacks Full Orbit 2026, built with Remotion. It is drawn at 1920x1080 and rendered at double scale, so the master is 3840x2160 at 60 frames per second.

- `src/launch.tsx` holds the running order. Each row is the bars on screen, the bars the scene was drawn for, and the scene.
- `src/near.tsx` simulates the drop that senses the other phone and carries the payment across.
- `src/liquid.tsx` draws the liquid with WebGL. Render with `--gl=angle`.
- `music-brief.md` holds the timing for the score. `music/` holds the two takes from ElevenLabs.

The 4K screen recordings in `public/4k/` and the mixed track `public/score.wav` stay out of git because of their size. You need both to render again.

```bash
bun install
bunx remotion studio
bunx remotion render Launch out/pasillo-4k.mp4 --scale=2 --gl=angle
```
