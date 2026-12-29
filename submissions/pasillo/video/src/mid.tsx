import React from 'react';
import { AbsoluteFill, Easing, Img, staticFile } from 'remotion';
import { Air, C, Clip, DOTS, inOut, Night, Phone, ramp, Say, useTick } from './kit';

const flag = (c: string) => staticFile(`art/flags/${c}.svg`);
const pop = Easing.bezier(0.2, 1.45, 0.4, 1);

type Msg = { at: number; h: number; mine?: boolean; body: React.ReactNode };
const Row: React.FC<{ k: string; v: string }> = ({ k, v }) => (
  <div
    style={{
      display: 'flex',
      justifyContent: 'space-between',
      gap: 30,
      marginTop: 8,
      color: '#aebac1',
    }}
  >
    {k}
    <b style={{ color: '#fff' }}>{v}</b>
  </div>
);
const Card: React.FC<{ title: string; children: React.ReactNode; action?: string }> = ({
  title,
  children,
  action,
}) => (
  <div style={{ width: 520, margin: '-4px -8px' }}>
    <b style={{ fontSize: 31 }}>{title}</b>
    <div style={{ marginTop: 8 }}>{children}</div>
    {action && (
      <div
        style={{
          borderTop: '1.5px solid #34434c',
          margin: '20px -26px -14px',
          padding: '18px 0',
          textAlign: 'center',
          color: '#3ddc97',
          fontWeight: 700,
        }}
      >
        {action}
      </div>
    )}
  </div>
);
const Week: React.FC<{ at: number }> = ({ at }) => {
  const f = useTick();
  return (
    <div style={{ display: 'flex', gap: 14, alignItems: 'flex-end', height: 132, marginTop: 16 }}>
      {[34, 22, 58, 30, 100, 46, 26].map((h, i) => (
        <i
          key={i}
          style={{
            flex: 1,
            height: `${h * ramp(f, at + 8 + i * 2, at + 26 + i * 2)}%`,
            borderRadius: 9,
            background: i === 4 ? 'linear-gradient(#d9b8ff,#8a42ff)' : '#5a3aa8',
          }}
        />
      ))}
    </div>
  );
};
const Code: React.FC = () => (
  <div
    style={{
      width: 236,
      height: 236,
      background: '#fff',
      borderRadius: 22,
      margin: '16px auto 4px',
      padding: 18,
      boxSizing: 'border-box',
      display: 'grid',
      gridTemplateColumns: 'repeat(21,1fr)',
    }}
  >
    {Array.from({ length: 441 }, (_, i) => {
      const x = i % 21,
        y = Math.floor(i / 21);
      const eye = [
        [0, 0],
        [14, 0],
        [0, 14],
      ].find(([a, b]) => x >= a! && x < a! + 7 && y >= b! && y < b! + 7);
      const on = eye
        ? (() => {
            const u = x - eye[0]!,
              v = y - eye[1]!;
            return u === 0 || v === 0 || u === 6 || v === 6 || (u > 1 && u < 5 && v > 1 && v < 5);
          })()
        : (Math.sin(i * 78.2) * 43758.5) % 1 > 0.02;
      return <i key={i} style={{ background: on ? '#0d0522' : '#fff' }} />;
    })}
  </div>
);

/** One conversation, five jobs. `at` is in ticks; a new job starts every two bars. */
const thread: Msg[] = [
  { at: 8, h: 92, mine: true, body: 'Send Maya $125 for dinner' },
  {
    at: 40,
    h: 372,
    body: (
      <Card title="Pasillo · Review transfer" action="Review & confirm">
        Ready to send money directly to Maya Rivera.
        <Row k="You send" v="$125.00" />
        <Row k="Maya receives" v="$125.00" />
      </Card>
    ),
  },
  { at: 126, h: 92, mine: true, body: '¿Cuánto gasté esta semana?' },
  {
    at: 154,
    h: 320,
    body: (
      <Card title="Tu semana">
        Gastaste
        <div style={{ fontFamily: DOTS, fontSize: 66, lineHeight: 1, marginTop: 8 }}>$385.60</div>
        <Week at={154} />
      </Card>
    ),
  },
  { at: 246, h: 92, mine: true, body: 'Change $125 to euros' },
  {
    at: 274,
    h: 340,
    body: (
      <Card title="Your exchange" action="Review & confirm">
        <Row k="You pay" v="$125.00" />
        <Row k="You receive" v="€115.00" />
        <Row k="Rate" v="$1 = €0.92" />
      </Card>
    ),
  },
  { at: 366, h: 92, mine: true, body: 'Charge $12.50 for coffee' },
  {
    at: 394,
    h: 400,
    body: (
      <Card title="Coffee · $12.50">
        <Code />
        <div style={{ textAlign: 'center', color: '#aebac1' }}>Show this code to your customer</div>
      </Card>
    ),
  },
  { at: 486, h: 92, mine: true, body: 'Posso sacar em dinheiro?' },
  {
    at: 514,
    h: 330,
    body: (
      <Card title="Saque com MoneyGram" action="Ver opções">
        <div style={{ display: 'flex', gap: 20, alignItems: 'center', marginTop: 14 }}>
          <Img src={staticFile('art/moneygram.svg')} style={{ width: 84 }} />
          <span>Veja se há saques disponíveis perto de você.</span>
        </div>
      </Card>
    ),
  },
];
const jobs = [
  { word: 'Send.', note: 'Say who. Say how much.' },
  { word: 'Ask.', note: 'It answers in your language.' },
  { word: 'Exchange.', note: 'See the rate before you say yes.' },
  { word: 'Get paid.', note: 'A code for your customer, in the chat.' },
  { word: 'Cash out.', note: 'With MoneyGram, where available.' },
];

export const Chat = () => {
  const f = useTick();
  let y = 0,
    scroll = 0;
  const placed = thread.map((m, i) => {
    const p = { ...m, y };
    y += m.h + 26;
    const need = Math.max(0, y - 800);
    const before = Math.max(0, y - (m.h + 26) - 800);
    scroll += ramp(f, m.at - 4, m.at + 20, 0, i ? need - before : 0, inOut);
    return p;
  });
  const job = Math.min(4, Math.floor(f / 120));
  const local = f - job * 120;
  const push = 1 + 0.045 * Math.sin((local / 120) * Math.PI);
  return (
    <AbsoluteFill style={{ perspective: 2200 }}>
      <Night x={72} y={104} />
      {jobs.map((j, i) =>
        f >= i * 120 - 2 && f < (i + 1) * 120 + 2 ? (
          <div key={i} style={{ position: 'absolute', left: 120, top: 380, width: 1000 }}>
            <Say at={i * 120 + 2} leave={(i + 1) * 120 - 10} size={176} weight={800}>
              {j.word}
            </Say>
            <Say
              at={i * 120 + 16}
              leave={(i + 1) * 120 - 10}
              size={50}
              weight={550}
              color={C.iris}
              style={{ letterSpacing: '-0.025em', marginTop: 20 }}
            >
              {j.note}
            </Say>
          </div>
        ) : null
      )}
      <div
        style={{
          position: 'absolute',
          right: 130,
          top: 46,
          transform: `rotateY(${-13 + 5 * Math.sin(f / 95)}deg) rotateX(${2.5 * Math.sin(f / 70)}deg) scale(${push})`,
          translate: `0 ${ramp(f, 0, 28, 420, 0)}px`,
        }}
      >
        <Phone h={1180} ratio={0.6}>
          <div style={{ position: 'absolute', inset: 0, background: '#0b0a12' }}>
            <Img
              src={staticFile('art/landscape.webp')}
              style={{
                position: 'absolute',
                bottom: 0,
                width: '100%',
                height: '60%',
                objectFit: 'cover',
                opacity: 0.35,
              }}
            />
          </div>
          <div style={{ position: 'absolute', inset: '148px 30px 0' }}>
            {placed.map((m, i) => {
              if (f < m.at - (m.mine ? 0 : 20)) return null;
              const typing = f < m.at;
              const p = ramp(
                f,
                typing ? m.at - 20 : m.at,
                typing ? m.at - 10 : m.at + 14,
                0,
                1,
                pop
              );
              return (
                <div
                  key={i}
                  style={{
                    position: 'absolute',
                    top: m.y - scroll,
                    [m.mine ? 'right' : 'left']: 0,
                    background: m.mine ? '#005c4b' : '#1f2c34',
                    color: '#f4f1fa',
                    borderRadius: m.mine ? '28px 7px 28px 28px' : '7px 28px 28px 28px',
                    padding: '22px 34px',
                    fontSize: 31,
                    lineHeight: 1.36,
                    fontWeight: 500,
                    overflow: 'hidden',
                    transformOrigin: m.mine ? '100% 0' : '0 0',
                    scale: String(0.7 + 0.3 * p),
                    opacity: Math.min(1, p * 1.6),
                  }}
                >
                  {typing ? (
                    <div style={{ display: 'flex', gap: 11, padding: '10px 0' }}>
                      {[0, 1, 2].map((k) => (
                        <i
                          key={k}
                          style={{
                            width: 15,
                            height: 15,
                            borderRadius: 9,
                            background: '#c7d0d6',
                            translate: `0 ${Math.sin(f / 3 - k) * 5}px`,
                          }}
                        />
                      ))}
                    </div>
                  ) : (
                    m.body
                  )}
                </div>
              );
            })}
          </div>
          <div
            style={{
              position: 'absolute',
              inset: '0 0 auto',
              height: 124,
              background: '#1c272e',
              display: 'flex',
              alignItems: 'center',
              gap: 20,
              padding: '10px 36px 0',
              boxSizing: 'border-box',
              color: '#fff',
              fontSize: 36,
              fontWeight: 700,
            }}
          >
            <Img
              src={staticFile('art/mark.png')}
              style={{
                width: 66,
                height: 66,
                borderRadius: 40,
                background: '#160a3d',
                objectFit: 'contain',
              }}
            />
            Pasillo
          </div>
        </Phone>
      </div>
      <Air dust={14} />
    </AbsoluteFill>
  );
};

export const notes: [string, string, string, string][] = [
  ['usdc', 'us', 'USD', '$125.00'],
  ['wbrl', 'br', 'BRL', 'R$645.00'],
  ['eurc', 'eu', 'EUR', '€115.00'],
  ['wmxn', 'mx', 'MXN', '$2,250.00'],
  ['gbpa', 'gb', 'GBP', '£95.00'],
  ['wars', 'ar', 'ARS', '$151,250'],
  ['jpyc', 'jp', 'JPY', '¥19,400'],
  ['wcop', 'co', 'COP', '$520,000'],
  ['chfau', 'ch', 'CHF', 'Fr101.00'],
  ['wpen', 'pe', 'PEN', 'S/420.00'],
  ['krw1', 'kr', 'KRW', '₩175,000'],
  ['wclp', 'cl', 'CLP', '$118,750'],
  ['audf', 'au', 'AUD', 'A$187.50'],
  ['wuyu', 'uy', 'UYU', '$U4,950'],
  ['cadd', 'ca', 'CAD', 'C$170.00'],
  ['sekau', 'se', 'SEK', 'kr1,200'],
  ['zaru', 'za', 'ZAR', 'R2,240'],
];
export const Note: React.FC<{ n: (typeof notes)[number]; w: number }> = ({
  n: [art, region, code, amount],
  w,
}) => (
  <div
    style={{
      width: w,
      height: w * 0.6,
      borderRadius: w * 0.075,
      overflow: 'hidden',
      position: 'relative',
      boxShadow: '0 0 0 2px rgba(231,222,252,.35),0 40px 90px rgba(0,0,0,.5)',
    }}
  >
    <Img
      src={staticFile(`art/notes/${art}.webp`)}
      style={{ position: 'absolute', width: '100%', height: '100%', objectFit: 'cover' }}
    />
    <div
      style={{
        position: 'absolute',
        inset: 0,
        background: 'linear-gradient(transparent 28%,rgba(6,2,20,.9))',
      }}
    />
    <div
      style={{
        position: 'absolute',
        left: w * 0.06,
        bottom: w * 0.045,
        fontFamily: DOTS,
        fontSize: w * 0.145,
        lineHeight: 1,
        color: '#fff',
      }}
    >
      {amount}
    </div>
    <div
      style={{
        position: 'absolute',
        right: w * 0.05,
        top: w * 0.05,
        display: 'flex',
        alignItems: 'center',
        gap: w * 0.02,
        padding: `${w * 0.014}px ${w * 0.03}px ${w * 0.014}px ${w * 0.016}px`,
        borderRadius: 99,
        background: 'rgba(10,4,30,.8)',
        color: '#fff',
        fontWeight: 700,
        fontSize: w * 0.055,
      }}
    >
      <Img
        src={flag(region)}
        style={{ width: w * 0.075, height: w * 0.075, borderRadius: 99, objectFit: 'cover' }}
      />
      {code}
    </div>
  </div>
);

/** Every note orbits the wallet. */
export const Orbit = () => {
  const f = useTick();
  const spin = f * 0.62 + ramp(f, 0, 50, -150, 0);
  const R = 960;
  return (
    <AbsoluteFill style={{ perspective: 1700, overflow: 'hidden' }}>
      <Night y={100} />
      <div
        style={{
          position: 'absolute',
          left: 960,
          top: 640,
          transformStyle: 'preserve-3d',
          transform: `translateZ(${ramp(f, 0, 240, -1050, -620, Easing.linear)}px) rotateX(${-13 + 4 * Math.sin(f / 60)}deg) rotateY(${spin}deg)`,
        }}
      >
        {notes.map((n, i) => {
          const a = (i / notes.length) * 360;
          const face = Math.cos(((a + spin) * Math.PI) / 180);
          return (
            <div
              key={i}
              style={{
                position: 'absolute',
                left: -190,
                top: -114 + Math.sin(i * 2.4) * 120,
                transform: `rotateY(${a}deg) translateZ(${R}px)`,
                filter: `brightness(${0.42 + 0.58 * Math.max(0, face)})`,
                backfaceVisibility: 'visible',
              }}
            >
              <Note n={n} w={380} />
            </div>
          );
        })}
      </div>
      <AbsoluteFill
        style={{ background: 'linear-gradient(#05030D 6%,rgba(5,3,13,.2) 34%,transparent)' }}
      />
      <div style={{ position: 'absolute', left: 0, right: 0, top: 84 }}>
        <Say at={6} size={150} align="center" weight={800}>
          17 currencies. One wallet.
        </Say>
      </div>
      <Air dust={26} />
    </AbsoluteFill>
  );
};

/** The list on the phone, with the same money standing beside it. */
export const Balances = () => {
  const f = useTick();
  return (
    <AbsoluteFill style={{ perspective: 2000 }}>
      <Night x={30} y={105} />
      <div
        style={{
          position: 'absolute',
          left: 200,
          top: 40,
          transform: `rotateY(${ramp(f, 0, 240, 16, 7, Easing.linear)}deg)`,
          translate: `0 ${ramp(f, 0, 26, 300, 0)}px`,
        }}
      >
        <Phone h={1000} ratio={430 / 820}>
          <Clip name="balances" />
        </Phone>
      </div>
      <div style={{ position: 'absolute', left: 900, top: 130 }}>
        <Say at={8} size={128}>
          {'Hold them all.'}
        </Say>
        <Say
          at={24}
          size={50}
          weight={550}
          color={C.iris}
          style={{ letterSpacing: '-0.025em', marginTop: 18 }}
        >
          Side by side, in one balance.
        </Say>
      </div>
      {notes.slice(1, 7).map((n, i) => {
        const s = 40 + i * 7;
        const p = ramp(f, s, s + 26, 0, 1);
        return (
          <div
            key={i}
            style={{
              position: 'absolute',
              left: 900 + (i % 3) * 312,
              top: 500 + Math.floor(i / 3) * 210 + (1 - p) * 260 + Math.sin(f / 26 + i) * 6,
              opacity: p,
              rotate: `${(1 - p) * 14}deg`,
            }}
          >
            <Note n={n} w={288} />
          </div>
        );
      })}
      <Air dust={14} />
    </AbsoluteFill>
  );
};

const pairs = [
  ['br', 'BRL', '5.16'],
  ['mx', 'MXN', '18.00'],
  ['gb', 'GBP', '0.76'],
  ['co', 'COP', '4,160'],
  ['ca', 'CAD', '1.36'],
  ['eu', 'EUR', '0.92'],
] as const;
export const Pairs = () => {
  const f = useTick();
  const i = Math.min(5, Math.floor(f / 30));
  const l = f - i * 30;
  const [region, code, rate] = pairs[i]!;
  return (
    <AbsoluteFill style={{ perspective: 2000 }}>
      <Night x={74} y={105} />
      <div style={{ position: 'absolute', left: 120, top: 150, width: 1000 }}>
        <Say at={2} size={96}>
          From dollars to
        </Say>
        <div style={{ height: 330, overflow: 'hidden', marginTop: 10 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 44,
              translate: `0 ${i || l < 14 ? ramp(l, 0, 13, 300, 0) : 0}px`,
            }}
          >
            <Img
              src={flag(region)}
              style={{
                width: 210,
                height: 210,
                borderRadius: 200,
                objectFit: 'cover',
                boxShadow: '0 0 0 6px rgba(231,222,252,.4),0 30px 80px rgba(0,0,0,.5)',
              }}
            />
            <span
              style={{
                fontSize: 310,
                fontWeight: 800,
                letterSpacing: '-0.06em',
                color: '#fff',
                lineHeight: 1,
              }}
            >
              {code}
            </span>
          </div>
        </div>
        <div
          style={{
            fontFamily: DOTS,
            fontSize: 118,
            color: C.iris,
            marginTop: 30,
            whiteSpace: 'pre',
          }}
        >
          $1 = {rate}
        </div>
        <Say
          at={20}
          size={46}
          weight={550}
          color={C.lavender}
          style={{ letterSpacing: '-0.025em', marginTop: 26 }}
        >
          The rate is there before you decide.
        </Say>
      </div>
      <div
        style={{
          position: 'absolute',
          right: 190,
          top: 40,
          transform: `rotateY(${ramp(f, 0, 180, -15, -6, Easing.linear)}deg)`,
        }}
      >
        <Phone h={1000} ratio={430 / 820}>
          <Clip name="pairs" />
        </Phone>
      </div>
      <Air dust={14} />
    </AbsoluteFill>
  );
};

export const Site: React.FC<{ clip: string; from?: number }> = ({ clip, from = 0 }) => {
  const f = useTick();
  return (
    <AbsoluteFill style={{ background: C.night, scale: String(ramp(f, 0, 44, 1.1, 1)) }}>
      <Clip name={clip} from={from} />
    </AbsoluteFill>
  );
};
