type Size = { readonly width: number; readonly height: number };
export type Division = Size & { readonly x: number; readonly y: number };
type Insets = {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
};

export const flat: Division = { x: 0, y: 0, width: 0, height: 0 };
const MIN_PORTRAIT_CANVAS_HEIGHT = 568;

function axis(rect: Division) {
  if (!rect.width || !rect.height) return '';
  return rect.width < rect.height ? 'vertical' : 'horizontal';
}

function column(start: number, end: number, limit = 560) {
  const width = Math.min(limit, end - start);
  return { left: start + (end - start - width) / 2, width };
}

export function layout({ width, height }: Size, insets: Insets, fold: Division) {
  const start = insets.left;
  const end = Math.max(start, width - insets.right);
  const available = end - start;
  const vertical = axis(fold) === 'vertical' && fold.x > start && fold.x + fold.width < end;
  const horizontal =
    axis(fold) === 'horizontal' &&
    fold.y > insets.top &&
    fold.y + fold.height < height - insets.bottom;
  const sideBySide = vertical || (!horizontal && available >= 640 && available >= height);
  const middle = start + available / 2;
  const sceneEnd = vertical ? fold.x : sideBySide ? middle : end;
  const controlsStart = vertical ? fold.x + fold.width : sideBySide ? middle : start;
  const controls = column(controlsStart, end);
  const scene = column(start, sceneEnd, 720);
  const canvasHeight = Math.max(height, MIN_PORTRAIT_CANVAS_HEIGHT);
  const panelTop = horizontal
    ? fold.y + fold.height
    : sideBySide
      ? insets.top + 8
      : Math.max(insets.top + 60, height * 0.47);
  const form = vertical ? controls : column(start, end);
  const table = column(scene.left, scene.left + scene.width, canvasHeight * 0.52);
  return { controls, scene, table, form, sideBySide, panelTop, height, canvasHeight, insets };
}

export function pageGeometry(insets: Insets, fold: Division) {
  return {
    division: axis(fold),
    lengths: {
      '--safe-left': insets.left + 'px',
      '--safe-right': insets.right + 'px',
      '--safe-top': insets.top + 'px',
      '--safe-bottom': insets.bottom + 'px',
      '--fold-x': fold.x + 'px',
      '--fold-y': fold.y + 'px',
      '--fold-width': fold.width + 'px',
      '--fold-height': fold.height + 'px',
    },
  };
}
