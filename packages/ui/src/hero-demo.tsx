'use client';

import type { landingCopy } from '@stellar-whatsapp/i18n';
import { useEffect, useRef, useState } from 'react';

type HeroDemoProps = {
  copy: (typeof landingCopy)[keyof typeof landingCopy];
  draft: string;
};

const sequence = [
  { duration: 4200, bubbles: [] },
  { duration: 950, bubbles: ['greeting'] },
  { duration: 850, bubbles: ['greeting', 'typing'] },
  { duration: 2150, bubbles: ['greeting', 'question'] },
  { duration: 1700, bubbles: ['question', 'request'] },
  { duration: 950, bubbles: ['request', 'typing'] },
  { duration: 3900, bubbles: ['request', 'review'] },
] as const;

const icons = {
  send: 'M3 3.5 21 12 3 20.5 6 12ZM6 12h15',
  copy: 'M9 9h11v12H9zM15 5V3H3v12h2',
  check: 'M4 12l5 5L20 6',
  read: 'm1 12 5 5L16 7m-6 8 2 2L22 7',
  pause: 'M8 5v14m8-14v14',
  play: 'M6 4v16l13-8z',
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

export function HeroDemo({ copy, draft }: HeroDemoProps) {
  const { demo } = copy;
  const composer = useRef<HTMLDivElement>(null);
  const message = useRef<HTMLSpanElement>(null);
  const [copied, setCopied] = useState(false);
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [paused, setPaused] = useState(false);
  const [step, setStep] = useState(0);
  const { duration, bubbles } = sequence[step]!;
  const running = !paused && !reduced && visible;

  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    function motion() {
      const reduce =
        preference.matches || document.documentElement.hasAttribute('data-reduced-motion');
      setReduced(reduce);
      if (reduce) setStep(0);
    }
    motion();
    preference.addEventListener('change', motion);
    let inView = false;
    const update = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      update();
    });
    observer.observe(composer.current!);
    document.addEventListener('visibilitychange', update);
    return () => {
      preference.removeEventListener('change', motion);
      document.removeEventListener('visibilitychange', update);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setStep((step + 1) % sequence.length), duration);
    return () => clearTimeout(timer);
  }, [step, running, duration]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copyMessage() {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
    } catch {
      setStep(0);
      setPaused(true);
      requestAnimationFrame(() => {
        if (message.current) getSelection()?.selectAllChildren(message.current);
      });
    }
  }

  function send() {
    setPaused(false);
    if (!reduced) setStep(1);
    else setStep(step ? 0 : sequence.length - 1);
  }

  const copyLabel = copied ? copy.copied : copy.copy;
  const review = (
    <>
      <strong>{demo.review}</strong>
      <span>
        <bdi>Maya Rivera</bdi>
        <bdi dir="ltr">$125.00</bdi>
      </span>
    </>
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
    review,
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
            onClick={() => setPaused(!paused)}
          >
            <Icon name={paused ? 'play' : 'pause'} />
          </button>
        )}
        <div className="hero-demo-field">
          <span ref={message} className={step ? 'hero-demo-sent' : undefined}>
            {draft}
          </span>
          {step > 0 && <strong aria-hidden="true">Pasillo · {demo.label}</strong>}
        </div>
        <button type="button" title={copyLabel} aria-label={copyLabel} onClick={copyMessage}>
          <Icon name={copied ? 'check' : 'copy'} />
        </button>
        <button
          type="button"
          className="hero-demo-send"
          title={demo.send}
          aria-label={demo.send}
          aria-expanded={reduced ? step > 0 : undefined}
          onClick={send}
        >
          <Icon name="send" />
        </button>
      </div>
      <span className="hero-demo-accessible" role="status">
        {copied ? copy.copied : ''}
      </span>
      <div className="hero-demo-accessible">
        {demo.question} {demo.request} {review}
      </div>
    </div>
  );
}
