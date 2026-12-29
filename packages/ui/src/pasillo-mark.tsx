import { useId } from 'react';

const wing = 'M3 5 C53 -7 126 11 172 66 C158 85 148 98 137 108 C89 108 38 66 3 5 Z';

function followControl(mark: SVGSVGElement | null) {
  if (!mark) return;
  const control = mark.closest('a, button');
  if (!control) return;

  const pointer = matchMedia('(hover: hover) and (pointer: fine)');
  let hovering = pointer.matches && control.matches(':hover');
  const sync = (event?: Event) => {
    if (event?.type === 'pointerenter') hovering = pointer.matches;
    if (event?.type === 'pointerleave') hovering = false;
    const active = hovering || control.matches(':focus-visible');
    for (const animation of mark.getAnimations({ subtree: true })) {
      animation.updatePlaybackRate(active ? 1.7 : 1);
    }
  };
  const events = ['pointerenter', 'pointerleave', 'focus', 'blur'];
  events.forEach((event) => control.addEventListener(event, sync));
  if (hovering || control.matches(':focus-visible')) sync();
  return () => events.forEach((event) => control.removeEventListener(event, sync));
}

export function PasilloMark() {
  const id = useId();
  return (
    <svg
      ref={followControl}
      viewBox="0 0 640 266"
      width="168"
      height="70"
      className="pasillo-mark"
      role="img"
      aria-label="Pasillo"
    >
      <defs>
        <linearGradient id={id + '-wing'} x1="0%" y1="3%" x2="95%" y2="90%">
          <stop offset="0" stopColor="#AA70FF" />
          <stop offset=".36" stopColor="#7425F7" />
          <stop offset=".76" stopColor="#38049E" />
          <stop offset="1" stopColor="#17004D" />
        </linearGradient>
        <linearGradient id={id + '-body'} x1="95%" y1="8%" x2="15%" y2="95%">
          <stop offset="0" stopColor="#C8A2FF" />
          <stop offset=".27" stopColor="#A675F6" />
          <stop offset=".57" stopColor="#6530E1" />
          <stop offset="1" stopColor="#6E21F7" />
        </linearGradient>
        <linearGradient id={id + '-fold'} x1="63%" y1="3%" x2="25%" y2="98%">
          <stop offset="0" stopColor="#5820D8" />
          <stop offset=".35" stopColor="#32109C" />
          <stop offset=".68" stopColor="#7934F0" />
          <stop offset="1" stopColor="#A374FE" />
        </linearGradient>
        <linearGradient id={id + '-word'} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop stopColor="#F5F1FF" />
          <stop offset="1" stopColor="#E5DFF3" />
        </linearGradient>
        <radialGradient id={id + '-nectar'} cx="35%" cy="26%" r="72%">
          <stop stopColor="#fffaff" />
          <stop offset=".38" stopColor="#e5a4ff" />
          <stop offset="1" stopColor="#7929ed" />
        </radialGradient>
        <radialGradient id={id + '-glow'}>
          <stop stopColor="#ba68ff" stopOpacity=".85" />
          <stop offset="1" stopColor="#9a50ff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g transform="translate(28 26)">
        <ellipse
          className="pasillo-ripple"
          cx="301"
          cy="45"
          rx="16"
          ry="11"
          fill="none"
          stroke="#dcafff"
          strokeWidth="3"
        />
        <g className="pasillo-nectar">
          <circle cx="301" cy="45" r="44" fill={`url(#${id}-glow)`} />
          <circle cx="301" cy="45" r="16" fill={`url(#${id}-nectar)`} />
        </g>
        <g className="pasillo-bird">
          <g transform="translate(172 66) rotate(11) scale(.71 .74) translate(-172 -66)">
            <path className="pasillo-wing pasillo-far" d={wing} fill={`url(#${id}-body)`} />
          </g>
          <path className="pasillo-wing" d={wing} fill={`url(#${id}-wing)`} />
          <path
            d="M73 207 C89 165 111 131 140 101 C151 87 160 76 172 66 C187 45 187 24 210 24 C226 24 230 30 245 29 L280 29 C261 33 242 32 230 43 C219 55 216 78 210 96 C201 122 182 141 157 155 C128 172 100 185 73 207 Z"
            fill={`url(#${id}-body)`}
          />
          <path
            d="M73 207 C89 165 111 131 140 101 C151 87 160 76 172 66 C190 80 194 105 174 130 C155 154 122 174 73 207 Z"
            fill={`url(#${id}-fold)`}
          />
        </g>
        <g
          fill={`url(#${id}-word)`}
          transform="translate(265 141) scale(0.10864000000000001 -0.097)"
        >
          <path d="M75 0V700H303Q386 700 439.5 672.5Q493 645 518.5 599.0Q544 553 544 494Q544 437 518.5 390.5Q493 344 440.0 316.0Q387 288 303 288H159V0ZM159 359H302Q386 359 422.0 396.0Q458 433 458 494Q458 559 422.0 594.5Q386 630 302 630H159Z" />
          <path
            transform="translate(570 0)"
            d="M234 -12Q173 -12 132.0 9.5Q91 31 71.0 66.5Q51 102 51 144Q51 195 77.5 230.5Q104 266 152.5 284.5Q201 303 267 303H400Q400 350 385.5 381.5Q371 413 343.5 429.0Q316 445 275 445Q227 445 192.0 421.0Q157 397 149 350H63Q69 404 99.5 440.5Q130 477 177.0 496.5Q224 516 275 516Q345 516 391.5 490.5Q438 465 461.0 419.5Q484 374 484 312V0H409L404 89Q394 68 378.5 49.5Q363 31 342.0 17.5Q321 4 294.5 -4.0Q268 -12 234 -12ZM247 59Q282 59 310.5 73.5Q339 88 359.0 113.5Q379 139 389.5 170.0Q400 201 400 235V238H274Q225 238 195.0 226.5Q165 215 152.0 194.5Q139 174 139 148Q139 121 151.5 101.0Q164 81 188.5 70.0Q213 59 247 59Z"
          />
          <path
            transform="translate(1104 0)"
            d="M260 -12Q197 -12 150.5 9.0Q104 30 76.5 67.5Q49 105 43 156H129Q134 130 150.0 108.0Q166 86 193.5 72.5Q221 59 261 59Q296 59 319.0 69.5Q342 80 353.5 98.0Q365 116 365 137Q365 168 350.5 184.0Q336 200 308.0 209.5Q280 219 240 226Q207 232 175.0 242.0Q143 252 118.0 268.5Q93 285 78.5 309.0Q64 333 64 368Q64 411 86.0 444.5Q108 478 149.5 497.0Q191 516 246 516Q327 516 377.0 477.0Q427 438 436 364H353Q348 402 320.5 423.5Q293 445 245 445Q198 445 173.5 426.0Q149 407 149 376Q149 356 162.5 340.5Q176 325 202.5 314.0Q229 303 268 296Q318 287 359.0 272.0Q400 257 425.5 227.5Q451 198 451 144Q451 97 427.5 62.0Q404 27 361.0 7.5Q318 -12 260 -12Z"
          />
          <path
            transform="translate(1596 0)"
            d="M78 0V504H162V0ZM120 611Q95 611 78.5 627.5Q62 644 62 669Q62 694 78.5 709.5Q95 725 120 725Q144 725 161.0 709.5Q178 694 178 669Q178 644 161.0 627.5Q144 611 120 611Z"
          />
          <path transform="translate(1826 0)" d="M70 0V720H154V0Z" />
          <path transform="translate(2039 0)" d="M70 0V720H154V0Z" />
          <path
            transform="translate(2252 0)"
            d="M295 -12Q225 -12 169.0 20.5Q113 53 81.0 112.5Q49 172 49 251Q49 332 81.5 391.5Q114 451 170.5 483.5Q227 516 297 516Q369 516 424.5 483.5Q480 451 512.5 391.5Q545 332 545 252Q545 172 512.0 112.5Q479 53 423.0 20.5Q367 -12 295 -12ZM296 60Q339 60 376.0 81.5Q413 103 436.0 146.0Q459 189 459 252Q459 316 436.5 358.5Q414 401 377.5 422.5Q341 444 297 444Q255 444 217.5 422.5Q180 401 157.5 358.5Q135 316 135 252Q135 189 157.5 146.0Q180 103 216.5 81.5Q253 60 296 60Z"
          />
        </g>
      </g>
    </svg>
  );
}
