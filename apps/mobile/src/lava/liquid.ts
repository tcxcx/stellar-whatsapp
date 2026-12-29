/**
 * Draws lava. White shapes go on a mask, the mask is blurred until they fuse, and a shader cuts the
 * blur at one height and lights it. The same three steps, numbers and lights as the launch film.
 */
import {
  BlendMode,
  FilterMode,
  MipmapMode,
  type SkCanvas,
  Skia,
  type SkPaint,
  type SkSurface,
  TileMode,
} from '@shopify/react-native-skia';

/** The mask covers the canonical phone, plus room above the glass so the lava has no edge there. */
const LEFT = 230;
const ABOVE = 110;
const WIDTH = 460;
const HEIGHT = 960;
/** The wide blur gives the lava its volume. It is smooth, so a third of the pixels hold it. */
const COARSE = 3;
const FAR_WIDTH = Math.ceil(WIDTH / COARSE);
const FAR_HEIGHT = HEIGHT / COARSE;
/** Points. */
const VOLUME = 31;
const CUT = 0.42;

const compile = (source: string) => {
  const effect = Skia.RuntimeEffect.Make(source);
  if (!effect) throw new Error('The lava shader did not compile');
  return effect;
};

/** Eight bits would band the highlights, so the wide blur keeps sixteen, split over two channels. */
const PACK = `
float4 pack(float v) { float s = clamp(v, 0.0, 1.0) * 255.0; float hi = floor(s); return float4(hi / 255.0, s - hi, 0.0, 1.0); }
float unpack(float4 c) { return c.r + c.g / 255.0; }`;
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
float dome(float2 p) {
  float2 t = (p + float2(${LEFT}.0, ${ABOVE}.0)) / ${COARSE.toFixed(1)} - 0.5;
  float2 i = floor(t) + 0.5;
  float2 f = fract(t);
  return mix(
    mix(unpack(far.eval(i)), unpack(far.eval(i + float2(1.0, 0.0))), f.x),
    mix(unpack(far.eval(i + float2(0.0, 1.0))), unpack(far.eval(i + float2(1.0, 1.0))), f.x),
    f.y);
}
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

export type Bench = {
  readonly near: SkSurface;
  readonly half: SkSurface;
  readonly far: SkSurface;
};
/** The three small canvases the lava is mixed on. They belong to the thread that makes them. */
export function makeBench(): Bench | null {
  'worklet';
  const near = Skia.Surface.MakeOffscreen(WIDTH, HEIGHT);
  const half = Skia.Surface.MakeOffscreen(FAR_WIDTH, FAR_HEIGHT);
  const far = Skia.Surface.MakeOffscreen(FAR_WIDTH, FAR_HEIGHT);
  return near && half && far ? { near, half, far } : null;
}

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
  look: Look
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

  const pass = Skia.Paint();
  pass.setBlendMode(BlendMode.Src);
  pass.setShader(
    across.makeShaderWithChildren(
      [],
      [body.makeShaderOptions(TileMode.Decal, TileMode.Decal, FilterMode.Linear, MipmapMode.None)]
    )
  );
  half.getCanvas().drawPaint(pass);
  half.flush();
  const wide = half.makeImageSnapshot();
  pass.setShader(
    down.makeShaderWithChildren(
      [],
      [wide.makeShaderOptions(TileMode.Clamp, TileMode.Clamp, FilterMode.Nearest, MipmapMode.None)]
    )
  );
  far.getCanvas().drawPaint(pass);
  far.flush();
  const volume = far.makeImageSnapshot();

  const angle = look.turned * Math.PI;
  const lit = Skia.Paint();
  lit.setShader(
    light.makeShaderWithChildren(
      [look.glow, look.pixel, look.show, Math.cos(angle), Math.sin(angle)],
      [
        body.makeShaderOptions(TileMode.Decal, TileMode.Decal, FilterMode.Linear, MipmapMode.None),
        volume.makeShaderOptions(
          TileMode.Clamp,
          TileMode.Clamp,
          FilterMode.Nearest,
          MipmapMode.None
        ),
      ]
    )
  );
  canvas.drawRect(Skia.XYWHRect(-LEFT, -ABOVE, WIDTH, HEIGHT), lit);
  // The recorded drawing keeps the textures alive. Letting go here stops them piling up between
  // garbage collections.
  body.dispose();
  wide.dispose();
  volume.dispose();
}
