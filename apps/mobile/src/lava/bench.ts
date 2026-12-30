/** The small canvases that lava is mixed on, and what its shaders share. */
import {
  BlendMode,
  FilterMode,
  MipmapMode,
  type SkCanvas,
  Skia,
  type SkImage,
  type SkRuntimeEffect,
  type SkSurface,
  TileMode,
} from '@shopify/react-native-skia';

/** The mask covers the canonical phone, plus room around the glass so the lava has no edge there. */
export const LEFT = 260;
export const ABOVE = 110;
export const WIDTH = 520;
export const HEIGHT = 1050;
/** The wide blur gives the lava its volume. It is smooth, so a third of the pixels hold it. */
export const COARSE = 3;
const FAR_WIDTH = Math.ceil(WIDTH / COARSE);
const FAR_HEIGHT = HEIGHT / COARSE;
/** The height at which the blurred mask becomes lava. */
export const CUT = 0.42;

export const compile = (source: string) => {
  const effect = Skia.RuntimeEffect.Make(source);
  if (!effect) throw new Error('The lava shader did not compile');
  return effect;
};

/** Eight bits would band the highlights, so smooth fields keep sixteen, split over two channels. */
export const PACK = `
float4 pack(float v) { float s = clamp(v, 0.0, 1.0) * 255.0; float hi = floor(s); return float4(hi / 255.0, s - hi, 0.0, 1.0); }
float unpack(float4 c) { return c.r + c.g / 255.0; }`;
/** Reads a packed field between its pixels. \`name\` is the function and \`child\` the canvas. */
export const smooth = (name: string, child: string) => `
float ${name}(float2 p) {
  float2 t = (p + float2(${LEFT}.0, ${ABOVE}.0)) / ${COARSE.toFixed(1)} - 0.5;
  float2 i = floor(t) + 0.5;
  float2 f = fract(t);
  return mix(
    mix(unpack(${child}.eval(i)), unpack(${child}.eval(i + float2(1.0, 0.0))), f.x),
    mix(unpack(${child}.eval(i + float2(0.0, 1.0))), unpack(${child}.eval(i + float2(1.0, 1.0))), f.x),
    f.y);
}`;

export type Bench = {
  readonly near: SkSurface;
  readonly half: SkSurface;
  readonly far: SkSurface;
  readonly folds: SkSurface;
};
/** They belong to the thread that makes them. */
export function makeBench(): Bench | null {
  'worklet';
  const near = Skia.Surface.MakeOffscreen(WIDTH, HEIGHT);
  const half = Skia.Surface.MakeOffscreen(FAR_WIDTH, FAR_HEIGHT);
  const far = Skia.Surface.MakeOffscreen(FAR_WIDTH, FAR_HEIGHT);
  const folds = Skia.Surface.MakeOffscreen(FAR_WIDTH, FAR_HEIGHT);
  return near && half && far && folds ? { near, half, far, folds } : null;
}

/** `packed` fields are read texel by texel, and nothing exists outside a `cut` one. */
export type Texture = {
  readonly image: SkImage;
  readonly read: 'packed' | 'smooth' | 'cut';
};
/**
 * Covers the whole mask with an effect. The garbage collector runs on its own thread, and a texture
 * that is let go there crashes the app, so everything that holds one is freed here.
 */
export function cover(
  canvas: SkCanvas,
  effect: SkRuntimeEffect,
  uniforms: readonly number[],
  textures: readonly Texture[],
  /** A pass onto a bench replaces what was there. The screen keeps what is under the lava. */
  over: 'bench' | 'screen'
) {
  'worklet';
  const children = textures.map(({ image, read }) => {
    'worklet';
    const edge = read === 'cut' ? TileMode.Decal : TileMode.Clamp;
    const filter = read === 'packed' ? FilterMode.Nearest : FilterMode.Linear;
    return image.makeShaderOptions(edge, edge, filter, MipmapMode.None);
  });
  const shader = effect.makeShaderWithChildren([...uniforms], children);
  const paint = Skia.Paint();
  paint.setShader(shader);
  if (over === 'bench') {
    paint.setBlendMode(BlendMode.Src);
    canvas.drawPaint(paint);
  } else canvas.drawRect(Skia.XYWHRect(-LEFT, -ABOVE, WIDTH, HEIGHT), paint);
  paint.dispose();
  shader.dispose();
  for (const child of children) child.dispose();
}
