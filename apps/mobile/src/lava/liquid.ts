/**
 * Draws lava. White shapes go on a mask, the mask is blurred until they fuse, and a shader cuts the
 * blur at one height and lights it. The same three steps, numbers and lights as the launch film.
 */
import { type SkCanvas, Skia, type SkPaint, TileMode } from '@shopify/react-native-skia';
import { ABOVE, type Bench, COARSE, compile, cover, CUT, LEFT, PACK, smooth } from './bench';
import { drawSheet, type Sheet, sheetHides } from './sheet';

/** Points. */
const VOLUME = 31;

const across = compile(`
uniform shader mask;
${PACK}
float4 main(float2 p) {
  float sum = 0.0;
  float total = 0.0;
  for (int i = -14; i <= 14; i++) {
    float x = float(i) / 14.0 * 2.6;
    float w = exp(-0.5 * x * x);
    sum += mask.eval(p * ${COARSE.toFixed(1)} + float2(x * ${VOLUME.toFixed(1)}, 0.0)).a * w;
    total += w;
  }
  return pack(sum / total);
}`);
const down = compile(`
uniform shader wide;
${PACK}
float4 main(float2 p) {
  float sum = 0.0;
  float total = 0.0;
  for (int i = -27; i <= 27; i++) {
    float x = float(i) * ${(COARSE / VOLUME).toFixed(5)};
    float w = exp(-0.5 * x * x);
    sum += unpack(wide.eval(p + float2(0.0, float(i)))) * w;
    total += w;
  }
  return pack(sum / total);
}`);
/** Violet core, pink rim, one bright highlight from the top left. */
const light = compile(`
uniform shader near;
uniform shader far;
uniform float glow;
uniform float pixel;
uniform float show;
uniform float2 facing;
${PACK}
const float CUT = ${CUT};
float mask(float2 p) { return near.eval(p + float2(${LEFT}.0, ${ABOVE}.0)).a; }
${smooth('dome', 'far')}
float height(float m) { return sqrt(clamp((m - CUT) / (1.0 - CUT), 0.0, 1.0)) * 0.035; }
float4 main(float2 p) {
  float w = dome(p);
  float m = mask(p);
  if (w < 0.002 && m < 0.002) return float4(0.0);
  float l = mask(p - float2(1.45, 0.0));
  float r = mask(p + float2(1.45, 0.0));
  float u = mask(p - float2(0.0, 1.45));
  float d = mask(p + float2(0.0, 1.45));
  float edge = length(float2(r - l, u - d)) / 2.9 * pixel * 1.2 + 0.012;
  float a = smoothstep(CUT - edge, CUT + edge, m);
  float3 c = float3(0.0);
  if (a > 0.0) {
    float2 fine = float2(height(r) - height(l), height(u) - height(d)) * 40.0;
    float2 wide = float2(
      dome(p + float2(7.3, 0.0)) - dome(p - float2(7.3, 0.0)),
      dome(p - float2(0.0, 7.3)) - dome(p + float2(0.0, 7.3))) * 9.5;
    float3 n = normalize(float3(-(fine + wide), 1.0));
    n.xy = float2(n.x * facing.x - n.y * facing.y, n.x * facing.y + n.y * facing.x);
    float core = smoothstep(0.42, 0.95, w);
    float rim = pow(1.0 - clamp((m - CUT) / (1.0 - CUT), 0.0, 1.0), 1.6);
    float up = n.y * 0.5 + 0.5;
    float3 deep = mix(float3(0.17, 0.02, 0.62), float3(0.31, 0.05, 0.92), up);
    c = mix(float3(0.66, 0.30, 1.0), deep, core);
    c = mix(c, float3(1.0, 0.62, 1.0), rim * 0.9);
    c += float3(0.62, 0.30, 1.0) * pow(up, 5.0) * 0.75 * (1.0 - core * 0.55);
    c *= 0.80 + 0.34 * clamp(dot(n, normalize(float3(-0.35, 0.75, 0.55))), 0.0, 1.0);
    c = mix(c, float3(1.0, 0.95, 1.0), pow(clamp(dot(n, normalize(float3(-0.52, 0.62, 0.59))), 0.0, 1.0), 34.0) * 0.89);
    c += float3(1.0, 0.45, 0.95) * pow(clamp(dot(n, normalize(float3(0.55, -0.62, 0.56))), 0.0, 1.0), 9.0) * 0.34;
  }
  float g = clamp(w * glow, 0.0, 1.0) * (1.0 - a);
  return float4(min(c, float3(1.0)) * a + float3(0.42, 0.12, 1.0) * g, a + g * 0.55) * show;
}`);

const white = Skia.Paint();
white.setColor(Skia.Color('#ffffff'));
white.setAntiAlias(true);

export type Look = {
  /** Points of blur. More lets the drops of a pour melt into one body. */
  readonly soft: number;
  readonly glow: number;
  /** 0 to 1. */
  readonly show: number;
  /** Points covered by one screen pixel, for a clean edge. */
  readonly pixel: number;
  /** Half turns between this phone and the light, so two facing phones show one lit body. */
  readonly turned: number;
};

/** `shapes` draws the body in points from the middle of the top edge. `canvas` must match that space. */
export function drawLiquid(
  canvas: SkCanvas,
  bench: Bench,
  shapes: (canvas: SkCanvas, paint: SkPaint) => void,
  look: Look,
  /** Lava spread over a photo. It is lit by its own shader until it has gathered into a drop. */
  sheet: Sheet | null = null
) {
  'worklet';
  const { near, half, far } = bench;
  const clear = Skia.Color('transparent');
  const mask = near.getCanvas();
  mask.clear(clear);
  const melt = Skia.Paint();
  melt.setImageFilter(Skia.ImageFilter.MakeBlur(look.soft, look.soft, TileMode.Decal, null));
  mask.saveLayer(melt);
  mask.translate(LEFT, ABOVE);
  shapes(mask, white);
  mask.restore();
  near.flush();
  const body = near.makeImageSnapshot();

  cover(half.getCanvas(), across, [], [{ image: body, read: 'cut' }], 'bench');
  half.flush();
  const wide = half.makeImageSnapshot();
  cover(far.getCanvas(), down, [], [{ image: wide, read: 'packed' }], 'bench');
  far.flush();
  const volume = far.makeImageSnapshot();

  if (!sheet || !sheetHides(sheet)) {
    const angle = look.turned * Math.PI;
    cover(
      canvas,
      light,
      [look.glow, look.pixel, look.show, Math.cos(angle), Math.sin(angle)],
      [
        { image: body, read: 'cut' },
        { image: volume, read: 'packed' },
      ],
      'screen'
    );
  }
  if (sheet) drawSheet(canvas, bench, body, volume, sheet, look.pixel);
  // The recorded drawing keeps the textures alive. Letting go here stops them piling up between
  // garbage collections.
  body.dispose();
  wide.dispose();
  volume.dispose();
}
