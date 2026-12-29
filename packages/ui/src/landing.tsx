'use client';

import type { landingCopy } from '@stellar-whatsapp/i18n';
import { type RefObject, useEffect, useReducer, useRef } from 'react';
import './hero-demo.css';
import './pasillo-mark.css';
import './landing.css';

export { HeroDemo } from './hero-demo';
export { PasilloMark } from './pasillo-mark';

type Copy = (typeof landingCopy)[keyof typeof landingCopy];

function StoreBadges({ soon }: { soon: string }) {
  return (
    <div className="pasillo-stores">
      <span>
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M16.9 1c.2 1.2-.4 2.6-1.2 3.5-.8 1-2 1.7-3.3 1.6-.1-1.3.5-2.6 1.3-3.5C14.5 1.7 15.9 1 16.9 1ZM20.9 8.1c-1.7 1-2.5 2.5-2.5 4.1 0 2.1 1.2 3.7 3 4.5-.4 1.2-.9 2.4-1.8 3.6-1 1.5-1.9 2.6-3.4 2.6-1.3 0-1.9-.9-3.9-.9-1.8 0-2.6.9-3.8.9-1.4 0-2.4-1.3-3.4-2.7-2.9-4.1-3.4-9.1-1.2-11.8C5 6.9 6.6 6.1 8.3 6.1c1.5 0 2.9 1 3.9 1 1 0 2.7-1.2 4.5-1.1 1.6 0 3.1.7 4.2 2.1Z" />
        </svg>
        <small>{soon}</small>
        <bdi dir="ltr">App Store</bdi>
      </span>
      <span>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#48c8ff" d="M2.6 1.5Q2 2 2 3v18q0 1 .6 1.5L13.3 12Z" />
          <path fill="#43d477" d="M2.6 1.5Q3.4.7 5 1.6l12 6.8-3.7 3.6Z" />
          <path fill="#ff455b" d="M2.6 22.5q.8.8 2.4-.1l12-6.8-3.7-3.6Z" />
          <path fill="#ffcb42" d="m13.3 12 3.7-3.6 4.3 2.4q2 1.2 0 2.4L17 15.6Z" />
        </svg>
        <small>{soon}</small>
        <bdi dir="ltr">Google Play</bdi>
      </span>
    </div>
  );
}

type Playback = 'poster' | 'playing' | 'paused' | 'error';

function playback(state: Playback, event: 'play' | 'pause' | 'ended' | 'error'): Playback {
  switch (event) {
    case 'play':
      return 'playing';
    case 'pause':
      return state === 'playing' ? 'paused' : state;
    case 'ended':
      return 'poster';
    case 'error':
      return 'error';
  }
}

export function PreviewFilm({
  className,
  label,
  src,
  poster,
  play,
  pause,
  loop = false,
  trailerRef,
}: {
  className: string;
  label: string;
  src: string;
  poster: string;
  play: string;
  pause: string;
  loop?: boolean;
  trailerRef?: RefObject<HTMLVideoElement | null>;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const pausedByUser = useRef(false);
  const [mode, dispatch] = useReducer(playback, 'poster');
  const playing = mode === 'playing';

  useEffect(() => {
    const video = ref.current!;
    const trailer = trailerRef?.current;
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    let visible = false;
    const sync = () => {
      const reduce =
        preference.matches || document.documentElement.hasAttribute('data-reduced-motion');
      video.loop = loop && !reduce;
      if (!visible || document.hidden || (trailer && !trailer.paused)) video.pause();
      else if (!reduce && !pausedByUser.current && video.paused) void video.play().catch(() => {});
    };
    const motionChanged = () => {
      if (preference.matches) video.pause();
      sync();
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = !!entry && entry.intersectionRatio >= 0.45;
        sync();
      },
      { threshold: 0.45 }
    );
    observer.observe(video);
    preference.addEventListener('change', motionChanged);
    trailer?.addEventListener('play', sync);
    trailer?.addEventListener('pause', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      observer.disconnect();
      preference.removeEventListener('change', motionChanged);
      trailer?.removeEventListener('play', sync);
      trailer?.removeEventListener('pause', sync);
      document.removeEventListener('visibilitychange', sync);
      video.pause();
    };
  }, [loop, trailerRef]);

  return (
    <div className={className}>
      <video
        ref={ref}
        src={src}
        poster={poster}
        muted
        playsInline
        preload="none"
        aria-label={label}
        onEnded={(event) => {
          dispatch('ended');
          event.currentTarget.load();
        }}
        onPlay={() => dispatch('play')}
        onPause={() => dispatch('pause')}
      />
      <button
        type="button"
        aria-label={playing ? pause : play}
        onClick={() => {
          const video = ref.current!;
          pausedByUser.current = !video.paused;
          if (video.paused) {
            trailerRef?.current?.pause();
            void video.play().catch(() => {
              if (video.error) video.controls = true;
            });
          } else video.pause();
        }}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
          <path d={playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M6 3v18l15-9z'} />
        </svg>
      </button>
    </div>
  );
}

export function LaunchSections({ copy, media }: { copy: Copy; media: string }) {
  const src = media + '/launch-v1';
  const ref = useRef<HTMLVideoElement>(null);
  const [mode, dispatch] = useReducer(playback, 'poster');
  useEffect(() => {
    const video = ref.current!;
    const onVisibility = () => {
      if (document.hidden && document.pictureInPictureElement !== video) video.pause();
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (
          entry &&
          entry.intersectionRatio < 0.25 &&
          document.fullscreenElement !== video &&
          document.pictureInPictureElement !== video
        )
          video.pause();
      },
      { threshold: 0.25 }
    );
    observer.observe(video);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      video.pause();
    };
  }, []);

  return (
    <div className="pasillo-launch">
      <section id="magnetic" className="pasillo-magnetic">
        <div>
          <h2 tabIndex={-1}>{copy.magnetic.title}</h2>
          <p>{copy.magnetic.body}</p>
          <StoreBadges soon={copy.magnetic.soon} />
        </div>
        <PreviewFilm
          className="pasillo-magnet"
          src={src + '-magnetic.mp4'}
          poster={src + '-magnetic.webp'}
          label={copy.magnetic.title}
          play={copy.play}
          pause={copy.pause}
          loop
          trailerRef={ref}
        />
      </section>
      <section id="trailer" className="pasillo-trailer">
        <h2 tabIndex={-1}>{copy.trailer.title}</h2>
        <div className="pasillo-screen">
          <video
            ref={ref}
            width="1280"
            height="720"
            preload="none"
            playsInline
            controls={mode === 'playing' || mode === 'paused'}
            poster={src + '.webp'}
            src={src + '.mp4'}
            aria-label={copy.trailer.title}
            onPlay={() => dispatch('play')}
            onPause={() => dispatch('pause')}
            onEnded={(event) => {
              dispatch('ended');
              event.currentTarget.load();
            }}
            onError={() => dispatch('error')}
          />
          {mode === 'poster' && (
            <button
              type="button"
              aria-label={copy.trailer.play}
              onClick={() => {
                const video = ref.current!;
                video.controls = true;
                video.focus({ preventScroll: true });
                void video.play().catch(() => {
                  if (video.error) dispatch('error');
                });
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
                <path d="M6 5a1.8 1.8 0 0 1 2.7-1.6l12 7a1.85 1.85 0 0 1 0 3.2l-12 7A1.8 1.8 0 0 1 6 19Z" />
              </svg>
              <bdi dir="ltr">2:20</bdi>
            </button>
          )}
          {mode === 'error' && <a href={src + '.mp4'}>{copy.trailer.fallback}</a>}
        </div>
      </section>
    </div>
  );
}
