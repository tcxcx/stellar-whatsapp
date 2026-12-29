import React from 'react';

type Piece = {
  plane: number[];
  bird: number[];
  colors: string[];
  vector: [string, string, string, string];
  line?: number;
};
const pieces: Piece[] = [
  {
    plane: [3, 5, 92, 28, 190, 51, 280, 74, 215, 82, 158, 89, 91, 97, 62, 66, 32, 35, 3, 5],
    bird: [3, 5, 53, -7, 126, 11, 172, 66, 158, 85, 148, 98, 137, 108, 89, 108, 38, 66, 3, 5],
    colors: ['#aa70ff', '#7425f7', '#38049e', '#17004d'],
    vector: ['0%', '3%', '95%', '90%'],
  },
  {
    plane: [
      38, 205, 57, 166, 76, 124, 91, 97, 148, 90, 218, 81, 280, 74, 280, 74, 280, 74, 280, 74, 280,
      74, 280, 74, 280, 74, 280, 74, 253, 89, 233, 100, 211, 112, 190, 123, 170, 134, 149, 145, 126,
      157, 108, 167, 87, 179, 75, 185, 51, 198, 38, 205,
    ],
    bird: [
      73, 207, 89, 165, 111, 131, 140, 101, 151, 87, 160, 76, 172, 66, 187, 45, 187, 24, 210, 24,
      226, 24, 230, 30, 245, 29, 280, 29, 261, 33, 242, 32, 230, 43, 219, 55, 216, 78, 210, 96, 201,
      122, 182, 141, 157, 155, 128, 172, 100, 185, 73, 207,
    ],
    colors: ['#c8a2ff', '#a675f6', '#6530e1', '#6e21f7'],
    vector: ['95%', '8%', '15%', '95%'],
    line: 26,
  },
  {
    plane: [
      78, 156, 82, 135, 86, 116, 91, 97, 148, 90, 218, 81, 280, 74, 227, 86, 171, 98, 116, 110, 103,
      126, 91, 141, 78, 156,
    ],
    bird: [
      73, 207, 89, 165, 111, 131, 140, 101, 151, 87, 160, 76, 172, 66, 190, 80, 194, 105, 174, 130,
      155, 154, 122, 174, 73, 207,
    ],
    colors: ['#5820d8', '#32109c', '#7934f0', '#a374fe'],
    vector: ['63%', '3%', '25%', '98%'],
  },
];

const shape = (piece: Piece, progress: number) =>
  piece.plane
    .map((v, i) => {
      const cmd =
        i === 0
          ? 'M'
          : i === 2
            ? 'C'
            : i === piece.line
              ? 'L'
              : i === (piece.line ?? -9) + 2
                ? 'C'
                : '';
      return cmd + (v + (piece.bird[i]! - v) * progress).toFixed(2);
    })
    .join(' ') + 'Z';

/** The paper plane (fold 0) unfolds into the Pasillo hummingbird (fold 1). */
export const Bird: React.FC<{
  fold: number;
  beat?: number;
  width: number;
  style?: React.CSSProperties;
}> = ({ fold, beat = 0, width, style }) => {
  const id = React.useId().replace(/:/g, '');
  return (
    <svg
      viewBox="0 0 282 210"
      width={width}
      style={{
        overflow: 'visible',
        filter: `brightness(${1.17 + 1.15 * (1 - fold)}) saturate(${0.12 + fold * 0.88})`,
        ...style,
      }}
    >
      <defs>
        {pieces.map((p, i) => (
          <linearGradient
            key={i}
            id={`${id}${i}`}
            x1={p.vector[0]}
            y1={p.vector[1]}
            x2={p.vector[2]}
            y2={p.vector[3]}
          >
            {p.colors.map((c, j) => (
              <stop key={j} offset={j / 3} stopColor={c} />
            ))}
          </linearGradient>
        ))}
      </defs>
      {pieces.map((p, i) => (
        <path
          key={i}
          d={shape(p, fold)}
          fill={`url(#${id}${i})`}
          transform={
            i === 0
              ? `translate(172 66) rotate(${beat * 16}) skewX(${beat * 11}) scale(1 ${1 - beat * 0.55}) translate(-172 -66)`
              : undefined
          }
        />
      ))}
    </svg>
  );
};
