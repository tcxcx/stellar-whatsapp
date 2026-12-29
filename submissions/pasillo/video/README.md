# Pasillo launch film

A 2 min 10 s film for Stellar Hacks Full Orbit 2026, built with Remotion. It is drawn at 1920x1080 and rendered at double scale, so the master is 3840x2160 at 60 frames per second.

- `src/launch.tsx` holds the running order. Each row is the bars on screen, the bars the scene was drawn for, and the scene.
- `src/near.tsx` simulates the drop that senses the other phone and carries the payment across.
- `src/liquid.tsx` draws the liquid with WebGL. Render with `--gl=angle`.
- `music/` holds the ElevenLabs takes. The final track opens with `elevenlabs-take-1.mp3`, moves to `elevenlabs-upbeat.mp3` at 0:30 and to `elevenlabs-samba-rock.mp3` at 0:46. The magnetic scene from 1:18 to 1:50 keeps its own score.
- `music-brief.md` holds the first timing brief for the score.

The 4K screen recordings in `public/4k/` and the mixed track `public/score.wav` stay out of git because of their size. You need both to render again.

```bash
bun install
bunx remotion studio
bunx remotion render Launch out/pasillo-4k.mp4 --scale=2 --gl=angle
```
