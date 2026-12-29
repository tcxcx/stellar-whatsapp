/** The drawing library the phone uses, on its web backend, without React Native around it. */
import type { CanvasKit, GrDirectContext, Surface } from 'canvaskit-wasm';
import { JsiSkApi } from '@shopify/react-native-skia/src/skia/web';
import { JsiSkSurface } from '@shopify/react-native-skia/src/skia/web/JsiSkSurface';

export * from '@shopify/react-native-skia/src/skia/types';

type Page = { readonly kit: CanvasKit; readonly gpu: GrDirectContext; readonly surface: Surface };
const { kit, gpu, surface } = (globalThis as unknown as { page: Page }).page;
export const Skia = JsiSkApi(kit);
/** On the web each offscreen canvas gets its own context, and textures cannot cross between them. */
Skia.Surface.MakeOffscreen = (width, height) =>
  new JsiSkSurface(kit, kit.MakeRenderTarget(gpu, width, height)!);
export const screen = new JsiSkSurface(kit, surface);
