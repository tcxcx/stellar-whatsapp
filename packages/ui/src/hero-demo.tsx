'use client';

import type { landingCopy } from '@stellar-whatsapp/i18n';
import { useEffect, useReducer, useRef, type PointerEvent } from 'react';
import { advance, scenes, type Scene } from './transfer-demo';

type HeroDemoProps = {
  copy: (typeof landingCopy)[keyof typeof landingCopy];
  draft: string;
};

const icons = {
  send: 'M3 3.5 21 12 3 20.5 6 12ZM6 12h15',
  copy: 'M9 9h11v12H9zM15 5V3H3v12h3',
  check: 'M4 12l5 5L20 6',
  read: 'm1 12 5 5L16 7m-6 8 2 2L22 7',
  pause: 'M8 5v14m8-14v14',
  play: 'M6 4v16l13-8z',
  next: 'M5 12h14m-6-6 6 6-6 6',
  replay: 'M3 11a9 9 0 1 1 2.5 7M3 4v7h7',
  fingerprint:
    'M4 10a8 8 0 0 1 16 0v3m-17 3c1-1 1-2 1-3m3 6c1-2 1-4 1-8a4 4 0 0 1 8 0c0 4 0 7-1 10m-4 0c1-4 1-7 1-10m7 6v1',
};

function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill={name === 'play' ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={name === 'pause' ? 3 : 1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

const initial = {
  scene: 'draft' as Scene,
  interacting: false,
  copied: false,
  paused: false,
  visible: false,
  reduced: false,
};
type Playback = typeof initial;
type Event =
  | { type: 'visibility' | 'motion' | 'interaction'; value: boolean }
  | { type: 'press' | 'timer'; scene: Scene }
  | { type: 'pause' | 'copied' | 'resetCopy' | 'select' };

function playback(state: Playback, event: Event): Playback {
  switch (event.type) {
    case 'interaction':
      return { ...state, interacting: event.value };
    case 'visibility':
      return { ...state, visible: event.value };
    case 'motion':
      return { ...state, reduced: event.value, scene: 'draft' };
    case 'pause':
      return { ...state, paused: !state.paused };
    case 'copied':
    case 'resetCopy':
      return { ...state, copied: event.type === 'copied' };
    case 'select':
      return { ...state, scene: 'draft', paused: true };
    case 'press':
    case 'timer': {
      if (event.scene !== state.scene) return state;
      const manual = state.reduced || state.paused || state.interacting;
      const action = event.type === 'press' && manual ? 'manual' : event.type;
      return { ...state, scene: advance(state.scene, action) };
    }
  }
}

function DemoAction({
  scene,
  demo,
  onPress,
  onInteraction,
}: {
  scene: Scene;
  demo: HeroDemoProps['copy']['demo'];
  onPress: () => void;
  onInteraction: (active: boolean) => void;
}) {
  const drag = useRef({ start: 0, range: 1, fraction: 0 });
  const review = scene === 'review';
  const send = scene === 'draft' || scene === 'question';
  const action = review
    ? demo.confirm
    : scene === 'receipt'
      ? demo.replay
      : send
        ? demo.send
        : demo.next;

  function start(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    drag.current.fraction = 0;
    if (!review) return;
    const button = event.currentTarget;
    const range = button.clientWidth - button.firstElementChild!.clientWidth;
    drag.current = {
      start: event.clientX,
      range: button.matches(':dir(rtl)') ? -range : range,
      fraction: 0,
    };
    button.setPointerCapture(event.pointerId);
    onInteraction(true);
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const button = event.currentTarget;
    if (!button.hasPointerCapture(event.pointerId)) return;
    const motion = drag.current;
    motion.fraction = (event.clientX - motion.start) / motion.range;
    const fraction = Math.max(0, Math.min(1, motion.fraction));
    button.setAttribute('data-dragging', '');
    button.style.setProperty('--slide', motion.range * fraction + 'px');
    button.style.setProperty('--fade', String(Math.max(0, 1 - fraction * 3)));
  }

  function release(event: PointerEvent<HTMLButtonElement>) {
    const button = event.currentTarget;
    button.style.removeProperty('--slide');
    button.style.removeProperty('--fade');
    button.removeAttribute('data-dragging');
    onInteraction(button.matches(':focus-visible'));
  }

  return (
    <button
      type="button"
      className={review ? 'hero-demo-send hero-demo-confirm' : 'hero-demo-send'}
      aria-label={action}
      title={action}
      onFocus={(event) => onInteraction(event.currentTarget.matches(':focus-visible'))}
      onBlur={() => onInteraction(false)}
      onPointerDown={start}
      onPointerMove={review ? move : undefined}
      onPointerUp={(event) => {
        if (review && event.isPrimary && drag.current.fraction >= 0.8) onPress();
      }}
      onLostPointerCapture={release}
      onClick={(event) => {
        if (event.detail === 0 || Math.abs(drag.current.fraction) < 0.03) onPress();
      }}
    >
      {review ? (
        <>
          <i>
            <Icon name="fingerprint" />
          </i>
          <span>{demo.slide}</span>
          <Icon name="next" />
        </>
      ) : (
        <Icon name={scene === 'receipt' ? 'replay' : send ? 'send' : 'next'} />
      )}
    </button>
  );
}

export function HeroDemo({ copy, draft }: HeroDemoProps) {
  const { demo } = copy;
  const composer = useRef<HTMLDivElement>(null);
  const message = useRef<HTMLSpanElement>(null);
  const [state, dispatch] = useReducer(playback, initial);
  const { scene, reduced, copied, paused, visible } = state;
  const { duration, bubbles } = scenes[scene];
  const running = !paused && !reduced && visible && !state.interacting;

  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const motion = () =>
      dispatch({
        type: 'motion',
        value: preference.matches || document.documentElement.hasAttribute('data-reduced-motion'),
      });
    motion();
    preference.addEventListener('change', motion);
    const element = composer.current!;
    const parent = element.closest('section');
    let inView = false;
    const update = () =>
      dispatch({ type: 'visibility', value: inView && !document.hidden && !parent?.inert });
    const observer = new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      update();
    });
    observer.observe(element);
    const changes = new MutationObserver(update);
    if (parent) changes.observe(parent, { attributes: true, attributeFilter: ['inert'] });
    document.addEventListener('visibilitychange', update);
    return () => {
      preference.removeEventListener('change', motion);
      document.removeEventListener('visibilitychange', update);
      observer.disconnect();
      changes.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => dispatch({ type: 'timer', scene }), duration);
    return () => clearTimeout(timer);
  }, [scene, running, duration]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => dispatch({ type: 'resetCopy' }), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copyMessage() {
    try {
      await navigator.clipboard.writeText(draft);
      dispatch({ type: 'copied' });
    } catch {
      dispatch({ type: 'select' });
      requestAnimationFrame(() => {
        if (message.current) getSelection()?.selectAllChildren(message.current);
      });
    }
  }

  const press = () => dispatch({ type: 'press', scene });
  const copyLabel = copied ? copy.copied : copy.copy;
  const completed = scene === 'receipt';
  const requesting = scene === 'question';
  const details = (
    <span>
      <bdi>Maya Rivera</bdi>
      <bdi dir="ltr">$125.00</bdi>
    </span>
  );
  const turns = {
    greeting: (
      <>
        {draft}
        <Icon name="read" />
      </>
    ),
    typing: (
      <>
        <i />
        <i />
        <i />
      </>
    ),
    question: demo.question,
    request: (
      <>
        {demo.request}
        <Icon name="read" />
      </>
    ),
    review: (
      <>
        <strong>{demo.review}</strong>
        {details}
      </>
    ),
    receipt: (
      <>
        <strong>
          <Icon name="check" />
          {demo.ready}
        </strong>
        {details}
      </>
    ),
  };

  return (
    <div
      className="hero-demo"
      role="group"
      aria-label={demo.label}
      data-running={running}
      data-reduced={reduced}
    >
      <div
        className="hero-demo-thread"
        aria-hidden="true"
        style={{ animationDuration: duration + 'ms' }}
      >
        {bubbles.map((name) => (
          <div className="hero-demo-row" key={name}>
            <div className={`hero-demo-bubble hero-demo-${name}`}>{turns[name]}</div>
          </div>
        ))}
      </div>
      <div className="hero-demo-composer" ref={composer}>
        {!reduced && (
          <button
            type="button"
            aria-label={paused ? copy.play : copy.pause}
            onClick={() => dispatch({ type: 'pause' })}
          >
            <Icon name={paused ? 'play' : 'pause'} />
          </button>
        )}
        {scene === 'review' ? (
          <b className="hero-demo-label">{demo.label}</b>
        ) : (
          <>
            <div className="hero-demo-field">
              <span ref={message} className={scene !== 'draft' ? 'hero-demo-sent' : undefined}>
                {draft}
              </span>
              {scene !== 'draft' && (
                <strong key={requesting ? 'request' : 'label'} aria-hidden="true">
                  {requesting ? (
                    demo.request
                  ) : completed ? (
                    demo.replay
                  ) : (
                    <>Pasillo · {demo.label}</>
                  )}
                </strong>
              )}
            </div>
            {scene === 'draft' && (
              <button
                type="button"
                onFocus={(event) =>
                  dispatch({
                    type: 'interaction',
                    value: event.currentTarget.matches(':focus-visible'),
                  })
                }
                onBlur={() => dispatch({ type: 'interaction', value: false })}
                title={copyLabel}
                aria-label={copyLabel}
                onClick={copyMessage}
              >
                <Icon name={copied ? 'check' : 'copy'} />
              </button>
            )}
          </>
        )}
        <DemoAction
          scene={scene}
          demo={demo}
          onPress={press}
          onInteraction={(value) => dispatch({ type: 'interaction', value })}
        />
      </div>
      <span className="hero-demo-accessible" role="status">
        {copied ? copy.copied : completed ? demo.ready : ''}
      </span>
      <div className="hero-demo-accessible">
        {draft} {demo.question} {demo.request} {demo.review} {details}
      </div>
    </div>
  );
}
