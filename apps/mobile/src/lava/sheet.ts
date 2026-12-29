/** Lava spread over a photo of a bill. The print shows through it in white. */
import type { SkCanvas, SkImage } from '@shopify/react-native-skia';
import { ABOVE, type Bench, COARSE, compile, cover, CUT, LEFT, PACK, smooth } from './bench';
import { HOME, mix } from './shape';

export type Sheet = {
  /** Null while the camera is still handing the photo over. What is underneath shows instead. */
  readonly photo: SkImage | null;
  /** Where the photo lies, in the lava's own points. */
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  /** 0 while the lava covers the glass, 1 once it is only the drop. */
  readonly melt: number;
  readonly shrink: number;
  readonly time: number;
};
/** The sheet hands over to the drop's own light over this part of the melt. */
const HANDOVER = [0.86, 0.97] as const;
export const sheetHides = ({ melt }: Sheet) => {
  'worklet';
  return melt < HANDOVER[0];
};

/** Slow folds, the way thick lava wrinkles as it moves. */
const wrinkle = compile(`
uniform float time;
uniform float carry;
${PACK}
float hash(float2 p) { p = fract(p * float2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(float2 p) {
  float2 i = floor(p);
  float2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + float2(1.0, 0.0)), f.x), mix(hash(i + float2(0.0, 1.0)), hash(i + float2(1.0, 1.0)), f.x), f.y);
}
float fbm(float2 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 4; i++) {
    s += a * noise(p);
    p = float2(1.6 * p.x - 1.2 * p.y, 1.2 * p.x + 1.6 * p.y) + 3.1;
    a *= 0.5;
  }
  return s;
}
float4 main(float2 q) {
  float2 home = float2(0.0, ${HOME.toFixed(1)});
  float2 p = q * ${COARSE.toFixed(1)} - float2(${LEFT}.0, ${ABOVE}.0);
  float2 at = (home + (p - home) / carry) * 0.0052;
  return pack(fbm(at * 1.1 + fbm(at + float2(time * 0.16, -time * 0.26)) * 2.6 + float2(0.0, time * 0.3)));
}`);

const spread = compile(`
uniform shader near;
uniform shader far;
uniform shader folds;
uniform shader photo;
uniform float4 box;
uniform float2 size;
uniform float melt;
uniform float carry;
uniform float has;
uniform float pixel;
${PACK}
${smooth('dome', 'far')}
${smooth('fold', 'folds')}
float mask(float2 p) { return near.eval(p + float2(${LEFT}.0, ${ABOVE}.0)).a; }
/** Points into the lava, read back from how much of a wide blur it fills. */
float depth(float2 p) { float w = clamp(dome(p), 0.004, 0.996); return 18.2 * log(w / (1.0 - w)); }
float3 paper(float2 uv) { return photo.eval(clamp(uv, 0.002, 0.998) * size).rgb; }
float bright(float2 uv) { return dot(paper(uv), float3(0.3, 0.59, 0.11)); }
/** Ink has bright paper on two opposite sides. A dark table does not. */
float stroke(float2 uv) {
  float2 k = 7.0 / box.zw;
  float a = min(bright(uv + float2(k.x, 0.0)), bright(uv - float2(k.x, 0.0)));
  float b = min(bright(uv + float2(0.0, k.y)), bright(uv - float2(0.0, k.y)));
  float c = min(bright(uv + k * 0.7), bright(uv - k * 0.7));
  float d = min(bright(uv + k * float2(0.7, -0.7)), bright(uv - k * float2(0.7, -0.7)));
  return smoothstep(0.1, 0.26, max(max(a, b), max(c, d)) - bright(uv));
}
float4 main(float2 p) {
  float2 home = float2(0.0, ${HOME.toFixed(1)});
  float m = mask(p);
  float l = mask(p - float2(1.45, 0.0));
  float r = mask(p + float2(1.45, 0.0));
  float u = mask(p - float2(0.0, 1.45));
  float d = mask(p + float2(0.0, 1.45));
  float edge = length(float2(r - l, u - d)) / 2.9 * pixel * 1.2 + 0.012;
  float inside = smoothstep(${CUT} - edge, ${CUT} + edge, m);
  float s = depth(p);
  float2 e = float2(6.0, 0.0);
  float2 g = float2(dome(p + e.xy) - dome(p - e.xy), dome(p + e.yx) - dome(p - e.yx)) * 6.5;
  g /= max(1.0, length(g));
  float bank = exp(-max(s, 0.0) / 24.0);
  // A small hole barely shows in the wide blur, so close to a rim the near one says how far it is.
  float outside = max(-s, max(${CUT} - m, 0.0) * 60.0);
  float rim = max(exp(-max(s, 0.0) / 5.0), pow(1.0 - clamp((m - ${CUT}) / (1.0 - ${CUT}), 0.0, 1.0), 1.6));
  float leaving = 1.0 - smoothstep(${HANDOVER[0]}, ${HANDOVER[1]}, melt);

  float4 under;
  if (melt < 0.001) {
    float2 bent = p + g * exp(-outside / 16.0) * 9.0 * (1.0 - inside);
    float heat = exp(-outside / 34.0);
    float room = (1.0 - 0.9 * smoothstep(560.0, 690.0, p.y)) * (1.0 - 0.72 * smoothstep(130.0, 40.0, p.y));
    float3 burn = room * mix(float3(1.0), float3(0.42, 0.24, 0.66), heat);
    float3 glow = float3(0.5, 0.16, 1.0) * heat * heat * 0.55;
    under = has > 0.5
      ? float4(paper((bent - box.xy) / box.zw) * burn + glow, 1.0)
      : float4(min(glow, float3(1.0)), 1.0 - burn.g);
  } else {
    float halo = exp(-max(-s, 0.0) / 40.0) * 0.4 * leaving;
    under = float4(float3(0.42, 0.2, 1.0) * halo, halo * 0.5);
  }
  if (inside <= 0.0) return under;

  float reach = 4.5 * carry;
  float2 fine = float2(fold(p + float2(reach, 0.0)) - fold(p - float2(reach, 0.0)), fold(p + float2(0.0, reach)) - fold(p - float2(0.0, reach))) * 5.0;
  float3 n = normalize(float3(-fine - g * bank * 1.7, 1.0));
  float up = 0.5 - 0.5 * n.y;
  float3 deep = mix(float3(0.17, 0.02, 0.62), float3(0.34, 0.07, 0.94), up);
  float3 lava = mix(deep, float3(0.66, 0.3, 1.0), bank * 0.75);
  lava = mix(lava, float3(1.0, 0.62, 1.0), rim * 0.85);
  lava += float3(0.62, 0.3, 1.0) * pow(up, 5.0) * 0.6;
  lava *= 0.8 + 0.34 * clamp(dot(n, normalize(float3(-0.35, -0.75, 0.55))), 0.0, 1.0);
  lava += float3(1.0, 0.85, 1.0) * pow(clamp(dot(n, normalize(float3(-0.52, -0.62, 0.59))), 0.0, 1.0), 30.0) * 0.55;
  if (has > 0.5 && melt < 0.6) {
    float2 at = home + (p - home) / carry;
    float2 seen = (at + n.xy * 7.0 - box.xy) / box.zw;
    float on = step(0.0, seen.x) * step(seen.x, 1.0) * step(0.0, seen.y) * step(seen.y, 1.0);
    float3 ink = mix(float3(0.62, 0.5, 0.9), float3(1.2, 1.0, 1.25), exp(-max(s, 0.0) / 70.0));
    lava += ink * stroke(seen) * on * smoothstep(3.0, 16.0, s) * (1.0 - smoothstep(0.1, 0.6, melt));
  }
  float a = inside * leaving;
  return float4(mix(under.rgb, min(lava, float3(1.0)), a), mix(under.a, 1.0, a));
}`);

/** `body` is the near blur of the shapes and `volume` the wide one. */
export function drawSheet(
  canvas: SkCanvas,
  bench: Bench,
  body: SkImage,
  volume: SkImage,
  sheet: Sheet,
  pixel: number
) {
  'worklet';
  const { photo, box, melt, shrink, time } = sheet;
  const carry = mix(1, shrink, 0.8);
  cover(bench.folds.getCanvas(), wrinkle, [time, carry], [], 'bench');
  bench.folds.flush();
  const folds = bench.folds.makeImageSnapshot();
  const seen = photo ?? body;
  cover(
    canvas,
    spread,
    [
      box.x,
      box.y,
      box.width,
      box.height,
      seen.width(),
      seen.height(),
      melt,
      carry,
      photo ? 1 : 0,
      pixel,
    ],
    [
      { image: body, read: 'cut' },
      { image: volume, read: 'packed' },
      { image: folds, read: 'packed' },
      { image: seen, read: 'smooth' },
    ],
    'screen'
  );
  folds.dispose();
}
