'use client';
import { Check, Copy, Menu, Pause, Play, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import s from './page.module.css';

function showAnswer(hash: string) {
  const answer = document.getElementById(hash.slice(1));
  if (answer instanceof HTMLDetailsElement) answer.open = true;
}

export function Navigation({
  children,
  label,
  brand,
  action,
}: {
  children: ReactNode;
  label: string;
  brand: ReactNode;
  action: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const reveal = () => showAnswer(location.hash);
    reveal();
    window.addEventListener('hashchange', reveal);
    return () => window.removeEventListener('hashchange', reveal);
  }, []);
  useEffect(() => {
    const header = root.current!;
    function closeExcept(target: EventTarget | null) {
      const element = target instanceof Element ? target : null;
      for (const d of header.querySelectorAll('details[open]')) {
        if (!d.contains(element)) d.removeAttribute('open');
      }
      if (!header.contains(element)) setOpen(false);
    }
    const outside = (event: Event) => closeExcept(event.target);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const active = header.querySelector('details[open]');
      if (active) {
        active.removeAttribute('open');
        active.querySelector('summary')?.focus();
      } else if (open) {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    const wide = matchMedia('(min-width: 1021px)');
    const reset = () => closeExcept(null);
    wide.addEventListener('change', reset);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      wide.removeEventListener('change', reset);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <header
      ref={root}
      className={s.header}
      onClick={(event) => {
        const link = event.target instanceof Element && event.target.closest('a');
        if (link) {
          if (link.hash) showAnswer(link.hash);
          setOpen(false);
          root.current
            ?.querySelectorAll('details[open]')
            .forEach((el) => el.removeAttribute('open'));
        }
      }}
    >
      <div className={s.bar}>
        {brand}
        <button
          className={s.hamburger}
          ref={toggle}
          aria-label={label}
          aria-expanded={open}
          aria-controls="site-nav"
          onClick={() => setOpen(!open)}
        >
          {open ? <X /> : <Menu />}
        </button>
        <nav aria-label={label} id="site-nav" data-open={open}>
          {children}
        </nav>
        {action}
      </div>
    </header>
  );
}
export function Message({ text, label, copied }: { text: string; label: string; copied: string }) {
  const [done, setDone] = useState(false);
  const message = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (done) {
      const t = setTimeout(() => setDone(false), 1800);
      return () => clearTimeout(t);
    }
  }, [done]);
  return (
    <div className={s.message}>
      <span ref={message}>{text}</span>
      <button
        title={done ? copied : label}
        aria-label={done ? copied : label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setDone(true);
          } catch {
            if (message.current) getSelection()?.selectAllChildren(message.current);
          }
        }}
      >
        {done ? <Check /> : <Copy />}
      </button>
      <span className={s.sr} role="status">
        {done ? copied : ''}
      </span>
    </div>
  );
}
export function Film({
  language,
  play,
  pause,
  transcript,
}: {
  language: string;
  play: string;
  pause: string;
  transcript: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const player = video.current!;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    const stop = () => {
      if (reduce.matches) player.pause();
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry || entry.intersectionRatio < 0.45) player.pause();
        else if (!reduce.matches && !player.currentTime) void player.play().catch(() => {});
      },
      { threshold: 0.45 }
    );
    observer.observe(player);
    reduce.addEventListener('change', stop);
    return () => {
      observer.disconnect();
      reduce.removeEventListener('change', stop);
    };
  }, [language]);
  return (
    <div className={s.film}>
      <video
        key={language}
        ref={video}
        poster={'/brand/first-' + language + '.png'}
        src={'/brand/first-' + language + '.mp4'}
        muted
        playsInline
        preload="none"
        aria-label={transcript}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <button
        type="button"
        aria-label={playing ? pause : play}
        onClick={() => {
          const v = video.current!;
          if (v.paused)
            void v.play().catch(() => {
              v.controls = true;
            });
          else v.pause();
        }}
      >
        {playing ? <Pause /> : <Play />}
      </button>
    </div>
  );
}
