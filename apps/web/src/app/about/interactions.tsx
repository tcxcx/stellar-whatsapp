'use client';
import { Menu, X } from 'lucide-react';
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
