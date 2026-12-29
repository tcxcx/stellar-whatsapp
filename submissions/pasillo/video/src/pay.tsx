import React from 'react';
import { AbsoluteFill, Easing, interpolate } from 'remotion';
import { Bird } from './bird';
import { bar, C, Clip, DOTS, Finger, inOut, Night, Phone, ramp, Say, useTick } from './kit';

const s = (seconds: number) => Math.round(seconds * 30);

/** One bubble, one plane: the message becomes the money. */
export const Hook = () => {
  const f = useTick();
  const text = 'Send Maya $125';
  const typed = text.slice(0, Math.floor(ramp(f, 4, 32, 0, text.length, Easing.linear)));
  const fold = ramp(f, 50, 64, 0, 1, inOut);
  const fly = ramp(f, 60, 112, 0, 1, Easing.bezier(0.45, 0, 0.6, 1));
  const x = -40 + fly * 1250;
  const y = 40 + Math.sin(fly * Math.PI) * -250 - fly * 120;
  return (
    <AbsoluteFill>
      <Night y={115} />
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div
          style={{
            background: '#005c4b',
            color: '#fff',
            borderRadius: '56px 14px 56px 56px',
            padding: '46px 64px',
            fontSize: 118,
            fontWeight: 600,
            letterSpacing: '-0.04em',
            whiteSpace: 'pre',
            lineHeight: 1.15,
            boxShadow: '0 40px 120px rgba(0,120,95,.35)',
            scale: String(ramp(f, 0, 14, 0.86, 1) * (1 - fold * 0.9)),
            rotate: `${fold * -14}deg`,
            opacity: 1 - ramp(f, 57, 64, 0, 1, Easing.linear),
          }}
        >
          {typed}
          {f < 40 && <span style={{ opacity: f % 16 < 10 ? 1 : 0 }}>|</span>}
        </div>
      </AbsoluteFill>
      <div
        style={{
          position: 'absolute',
          left: 960 - 150 + x,
          top: 540 - 110 + y,
          opacity: ramp(f, 57, 63),
          scale: String(ramp(f, 57, 75, 0.5, 1)),
          rotate: `${interpolate(fly, [0, 0.5, 1], [-18, -2, 8])}deg`,
        }}
      >
        <Bird fold={0} width={300} />
      </div>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <Say at={66} size={148} align="center">
          {'Money moves\nlike a message.'}
        </Say>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

const Side: React.FC<{
  x: number;
  y: number;
  at: number;
  leave?: number;
  label: string;
  children: string;
  right?: boolean;
}> = ({ x, y, at, leave = 1e6, label, children }) => (
  <div style={{ position: 'absolute', left: x, top: y, width: 520 }}>
    <Say
      at={at}
      leave={leave}
      size={34}
      weight={600}
      color={C.iris}
      style={{ letterSpacing: '-0.01em', marginBottom: 12 }}
    >
      {label}
    </Say>
    <Say at={at + 4} leave={leave} size={80}>
      {children}
    </Say>
  </div>
);

export const Approve = () => {
  const f = useTick();
  const go = s(4.2);
  return (
    <AbsoluteFill>
      <Night x={50} y={110} strength={ramp(f, 0, 30, 0.5, 1)} />
      <div
        style={{
          position: 'absolute',
          left: 700,
          top: 30,
          scale: String(ramp(f, 0, 26, 0.88, 1)),
          opacity: ramp(f, 0, 8),
        }}
      >
        <Phone h={1020} ratio={430 / 820} style={{ marginLeft: -7 }}>
          <Clip name="send" />
        </Phone>
      </div>
      <Side x={110} y={330} at={10} leave={go} label="You see">
        {'The exact\namount.'}
      </Side>
      <Side x={1370} y={330} at={26} leave={go} label="You see">
        {'The exact\nperson.'}
      </Side>
      <Side x={110} y={390} at={go + 12} label="You decide">
        {'Slide to\napprove.'}
      </Side>
      <Side x={1370} y={390} at={s(6)} label="Then">
        {'Maya gets\nthe link.'}
      </Side>
    </AbsoluteFill>
  );
};

const terms = [
  ['Amount', '$125.00'],
  ['To', 'Maya Rivera'],
  ['From', 'Main wallet'],
  ['Expires', '5 min'],
] as const;

export const Trust = () => {
  const f = useTick();
  const b2 = bar(2);
  const tamper = bar(4);
  const sign = ramp(f, b2 + 34, b2 + 74, 0, 1, Easing.linear);
  const lock = ramp(f, b2 + 74, b2 + 88);
  const broken = ramp(f, tamper + 26, tamper + 36);
  const shake =
    f > tamper + 26 && f < tamper + 44 ? Math.sin(f * 2.4) * 12 * (1 - (f - tamper - 26) / 18) : 0;
  const amount = f < tamper + 8 ? '$125.00' : '$1,250.00';
  const show = f >= b2 - 4;
  return (
    <AbsoluteFill>
      <Night x={show ? 70 : 50} y={108} />
      {f < b2 + 4 && (
        <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', gap: 30 }}>
          <Say at={2} leave={b2 - 9} size={168} align="center" color={C.muted}>
            The AI can ask.
          </Say>
          <Say at={bar(0.75)} leave={b2 - 9} size={168} align="center">
            Only you can sign.
          </Say>
        </AbsoluteFill>
      )}
      {show && (
        <>
          <div style={{ position: 'absolute', left: 130, top: 310, width: 860 }}>
            <Say at={b2} leave={tamper - 9} size={108}>
              {'Your passkey\nseals every detail.'}
            </Say>
            <Say
              at={b2 + 24}
              leave={tamper - 9}
              size={46}
              weight={550}
              color={C.iris}
              style={{ marginTop: 38, letterSpacing: '-0.025em' }}
            >
              {'Face ID or fingerprint, on your phone.\nPasillo never holds your key.'}
            </Say>
          </div>
          <div style={{ position: 'absolute', left: 130, top: 310, width: 860 }}>
            <Say at={tamper} size={108}>
              {'Change one digit.\nThe seal breaks.'}
            </Say>
            <Say
              at={tamper + 30}
              size={46}
              weight={550}
              color={C.iris}
              style={{ marginTop: 38, letterSpacing: '-0.025em' }}
            >
              {'No match, no payment.\nYou review it again.'}
            </Say>
          </div>
          <div
            style={{
              position: 'absolute',
              right: 150,
              top: 165,
              width: 700,
              height: 750,
              borderRadius: 64,
              padding: '52px 60px',
              boxSizing: 'border-box',
              color: C.cloud,
              background: 'linear-gradient(160deg,#35118f,#0d0626 48%,#4b1bc0)',
              boxShadow: `inset 0 0 0 2px ${broken > 0.5 ? '#ff6b8a' : `rgba(176,138,255,${0.3 + lock * 0.7})`}, 0 50px 150px rgba(80,20,220,.5)`,
              translate: `${shake}px ${ramp(f, b2 - 4, b2 + 20, 120, 0)}px`,
              opacity: ramp(f, b2 - 4, b2 + 8),
            }}
          >
            {terms.map(([k, v], i) => (
              <div
                key={k}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'baseline',
                  padding: '19px 0',
                  borderBottom: '1px solid rgba(231,222,252,.14)',
                  fontSize: 40,
                  opacity: ramp(f, b2 + 6 + i * 5, b2 + 16 + i * 5),
                }}
              >
                <span style={{ color: C.muted }}>{k}</span>
                {i === 0 ? (
                  <span
                    style={{
                      fontFamily: DOTS,
                      fontSize: 68,
                      lineHeight: '52px',
                      color: f >= tamper + 8 ? '#ff8fa6' : '#fff',
                    }}
                  >
                    {amount}
                  </span>
                ) : (
                  <b style={{ fontWeight: 650 }}>{v}</b>
                )}
              </div>
            ))}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                marginTop: 40,
                gap: 20,
              }}
            >
              <div
                style={{ position: 'relative', scale: String(1 + 0.08 * Math.sin(lock * Math.PI)) }}
              >
                <Finger
                  size={170}
                  progress={sign * (1 - broken)}
                  color={lock > 0.4 ? '#fff' : C.iris}
                />
              </div>
              <div
                style={{
                  fontSize: 38,
                  fontWeight: 700,
                  color: broken > 0.5 ? '#ff8fa6' : lock > 0.4 ? '#fff' : C.muted,
                }}
              >
                {broken > 0.5 ? 'Not approved' : lock > 0.4 ? 'Approved by you' : 'Waiting for you'}
              </div>
            </div>
          </div>
        </>
      )}
    </AbsoluteFill>
  );
};
