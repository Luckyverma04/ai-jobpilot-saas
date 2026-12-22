import { memo, type ReactNode } from 'react';

/**
 * Flight Deck backgrounds, one per feature. Each feature has its own colour mood
 * (a static mesh wash), its own texture (CSS patterns adapted from the 21st.dev
 * "BG Patterns" component: dots, grid, ruled lines, crosshairs, stripes, rings) and
 * its own original SVG chart scene. Everything is static, so scrolling stays smooth;
 * see styles/flightdeck.css for the per-feature settings.
 * Pure vector, no network or image requests, decorative only (aria-hidden), and kept
 * at low contrast so they never compete with data. Colours come from theme tokens, so
 * every palette and light/dark mode is supported automatically.
 */
export type BackgroundVariant =
  | 'app'
  | 'dashboard'
  | 'jobs'
  | 'matches'
  | 'resume'
  | 'interview'
  | 'agent'
  | 'applications'
  | 'billing'
  | 'admin'
  | 'profile'
  | 'automation'
  | 'auth'
  | 'landing';

export function backgroundForPath(pathname: string): BackgroundVariant {
  const p = pathname.toLowerCase();
  const table: [string, BackgroundVariant][] = [
    ['/interview', 'interview'],
    ['/automation', 'automation'],
    ['/agent', 'agent'],
    ['/career-agent', 'agent'],
    ['/matches', 'matches'],
    ['/skill', 'matches'],
    ['/jobs', 'jobs'],
    ['/discover', 'jobs'],
    ['/sources', 'jobs'],
    ['/resume', 'resume'],
    ['/ats', 'resume'],
    ['/applications', 'applications'],
    ['/tracker', 'applications'],
    ['/billing', 'billing'],
    ['/admin', 'admin'],
    ['/profile', 'profile'],
    ['/preferences', 'profile'],
    ['/settings', 'profile'],
  ];
  for (const [prefix, v] of table) if (p.startsWith(prefix)) return v;
  return p === '/' || p.startsWith('/dashboard') ? 'dashboard' : 'app';
}

const W = 1440;
const H = 900;

/** Topographic contour rings — the chart-paper texture shared by every scene. */
function Contours({ cx, cy, rings = 7, step = 46 }: { cx: number; cy: number; rings?: number; step?: number }) {
  return (
    <g fill="none" stroke="var(--chart-line)" strokeWidth="1.2">
      {Array.from({ length: rings }, (_, i) => {
        const r = 60 + i * step;
        const wob = 0.12 + (i % 3) * 0.04;
        return (
          <path
            key={i}
            d={`M ${cx - r} ${cy} C ${cx - r} ${cy - r * (1 + wob)}, ${cx + r * (1 - wob)} ${cy - r}, ${cx + r} ${cy - r * 0.1} S ${cx + r * 0.4} ${cy + r * (1 + wob)}, ${cx - r * 0.2} ${cy + r * 0.92} S ${cx - r} ${cy + r * 0.3}, ${cx - r} ${cy}`}
          />
        );
      })}
    </g>
  );
}

/** The signature flight route: a dashed great-circle arc with waypoints. */
function Route({ d, points }: { d: string; points: [number, number][] }) {
  return (
    <g>
      <path d={d} fill="none" stroke="var(--primary)" strokeOpacity="0.32" strokeWidth="1.6" strokeDasharray="2 9" strokeLinecap="round" />
      {points.map(([x, y], i) => (
        <g key={i}>
          <circle cx={x} cy={y} r="9" fill="var(--primary)" fillOpacity="0.08" />
          <circle cx={x} cy={y} r="3.2" fill={i === points.length - 1 ? 'var(--beacon)' : 'var(--primary)'} fillOpacity="0.7" />
        </g>
      ))}
    </g>
  );
}

function Glow({ cx, cy, r, color, opacity = 0.16 }: { cx: number; cy: number; r: number; color: string; opacity?: number }) {
  const id = `g-${cx}-${cy}-${color.replace(/[^a-z]/gi, '')}`;
  return (
    <>
      <defs>
        <radialGradient id={id}>
          <stop offset="0" stopColor={color} stopOpacity={opacity} />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx={cx} cy={cy} r={r} fill={`url(#${id})`} />
    </>
  );
}

function Network({ nodes, edges }: { nodes: [number, number][]; edges: [number, number][] }) {
  return (
    <g>
      <g stroke="var(--aurora)" strokeOpacity="0.22" strokeWidth="1">
        {edges.map(([a, b], i) => (
          <line key={i} x1={nodes[a]![0]} y1={nodes[a]![1]} x2={nodes[b]![0]} y2={nodes[b]![1]} />
        ))}
      </g>
      {nodes.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={i % 4 === 0 ? 4 : 2.4} fill="var(--aurora)" fillOpacity={i % 4 === 0 ? 0.5 : 0.32} />
      ))}
    </g>
  );
}

function grid(cols: number, rows: number, x0: number, y0: number, dx: number, dy: number, jitter = 0) {
  const pts: [number, number][] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      pts.push([x0 + c * dx + (((r * 7 + c * 13) % 5) - 2) * jitter, y0 + r * dy + (((r * 11 + c * 3) % 5) - 2) * jitter]);
  return pts;
}

const SCENES: Record<BackgroundVariant, () => ReactNode> = {
  app: () => (
    <>
      <Glow cx={1180} cy={120} r={520} color="var(--primary)" />
      <Contours cx={1240} cy={760} />
      <Route d="M -40 700 C 360 560, 760 640, 1480 260" points={[[420, 600], [980, 470]]} />
    </>
  ),
  dashboard: () => (
    <>
      <Glow cx={1160} cy={60} r={560} color="var(--primary)" opacity={0.18} />
      <Glow cx={160} cy={860} r={420} color="var(--aurora)" opacity={0.1} />
      <Contours cx={1260} cy={200} rings={8} />
      <Contours cx={120} cy={860} rings={5} step={52} />
      <Route d="M -40 820 C 300 760, 520 520, 860 470 S 1260 220, 1500 120" points={[[300, 742], [640, 520], [1020, 380], [1330, 190]]} />
    </>
  ),
  jobs: () => {
    const cx = 1150;
    const cy = 300;
    return (
      <>
        <Glow cx={cx} cy={cy} r={460} color="var(--primary)" opacity={0.16} />
        <g fill="none" stroke="var(--primary)" strokeOpacity="0.16" strokeWidth="1.1">
          <circle cx={cx} cy={cy} r={250} />
          {[60, 130, 200, 250].map((rx) => (
            <ellipse key={rx} cx={cx} cy={cy} rx={rx} ry={250} />
          ))}
          {[-180, -100, 0, 100, 180].map((dy) => (
            <ellipse key={dy} cx={cx} cy={cy + dy} rx={Math.sqrt(250 * 250 - dy * dy)} ry={18} />
          ))}
        </g>
        <Route d="M 980 180 Q 1150 40 1320 260" points={[[980, 180], [1320, 260]]} />
        <Route d="M 1010 420 Q 1200 520 1360 380" points={[[1010, 420], [1360, 380]]} />
        <Contours cx={160} cy={820} rings={6} />
      </>
    );
  },
  matches: () => {
    const nodes = grid(6, 4, 900, 120, 100, 120, 14);
    const edges: [number, number][] = [];
    nodes.forEach((_, i) => {
      if ((i + 1) % 6) edges.push([i, i + 1]);
      if (i + 6 < nodes.length && i % 2 === 0) edges.push([i, i + 7 < nodes.length && (i + 1) % 6 ? i + 7 : i + 6]);
    });
    return (
      <>
        <Glow cx={1160} cy={300} r={520} color="var(--aurora)" opacity={0.16} />
        <Glow cx={200} cy={800} r={400} color="var(--runway)" opacity={0.1} />
        <Network nodes={nodes} edges={edges} />
        <g fill="none" stroke="var(--runway)" strokeOpacity="0.16">
          {[80, 140, 200].map((r) => (
            <circle key={r} cx={180} cy={780} r={r} strokeDasharray={r === 140 ? '3 7' : undefined} />
          ))}
        </g>
      </>
    );
  },
  resume: () => (
    <>
      <Glow cx={1180} cy={160} r={480} color="var(--primary)" opacity={0.12} />
      <g transform="translate(1040 90) rotate(6)">
        {[0, 1].map((i) => (
          <g key={i} transform={`translate(${i * -46} ${i * 28})`}>
            <rect width="300" height="390" rx="10" fill="var(--card)" fillOpacity="0.55" stroke="var(--primary)" strokeOpacity="0.16" />
            <rect x="28" y="34" width="140" height="12" rx="6" fill="var(--primary)" fillOpacity="0.18" />
            {Array.from({ length: 11 }, (_, l) => (
              <rect key={l} x="28" y={74 + l * 26} width={l % 4 === 3 ? 150 : 244} height="6" rx="3" fill="var(--foreground)" fillOpacity="0.07" />
            ))}
          </g>
        ))}
      </g>
      <g stroke="var(--chart-line)">
        {Array.from({ length: 18 }, (_, i) => (
          <line key={i} x1="0" x2={W} y1={i * 52} y2={i * 52} />
        ))}
      </g>
    </>
  ),
  interview: () => (
    <>
      <Glow cx={1160} cy={220} r={500} color="var(--aurora)" opacity={0.14} />
      <g transform="translate(860 700)">
        {Array.from({ length: 48 }, (_, i) => {
          const h = 16 + Math.abs(Math.sin(i * 0.55) * Math.cos(i * 0.17)) * 120;
          return <rect key={i} x={i * 12} y={-h / 2} width="5" height={h} rx="2.5" fill="var(--primary)" fillOpacity="0.16" />;
        })}
      </g>
      <g fill="none" stroke="var(--aurora)" strokeOpacity="0.2" strokeWidth="1.3">
        <path d="M1080 150 h220 a24 24 0 0 1 24 24 v80 a24 24 0 0 1 -24 24 h-150 l-30 30 v-30 h-40 a24 24 0 0 1 -24 -24 v-80 a24 24 0 0 1 24 -24 z" />
        <path d="M940 330 h150 a20 20 0 0 1 20 20 v56 a20 20 0 0 1 -20 20 h-110 v24 l-24 -24 h-16 a20 20 0 0 1 -20 -20 v-56 a20 20 0 0 1 20 -20 z" />
      </g>
      <Contours cx={120} cy={140} rings={5} />
    </>
  ),
  agent: () => (
    <>
      <Glow cx={1100} cy={260} r={360} color="var(--aurora)" opacity={0.26} />
      <Glow cx={1240} cy={420} r={280} color="var(--primary)" opacity={0.2} />
      <Glow cx={300} cy={780} r={340} color="var(--runway)" opacity={0.08} />
      <g fill="none" stroke="var(--aurora)" strokeOpacity="0.2">
        <ellipse cx={1140} cy={320} rx={300} ry={90} transform="rotate(-18 1140 320)" />
        <ellipse cx={1140} cy={320} rx={220} ry={220} strokeDasharray="2 8" />
        <ellipse cx={1140} cy={320} rx={360} ry={130} transform="rotate(24 1140 320)" strokeOpacity="0.12" />
      </g>
      <circle cx={1435} cy={224} r="4" fill="var(--aurora)" fillOpacity="0.6" />
      <circle cx={860} cy={400} r="3" fill="var(--primary)" fillOpacity="0.6" />
    </>
  ),
  applications: () => (
    <>
      <Glow cx={1200} cy={100} r={460} color="var(--primary)" opacity={0.12} />
      <g stroke="var(--primary)" strokeOpacity="0.12" strokeDasharray="4 10">
        {[0, 1, 2, 3, 4].map((i) => (
          <line key={i} x1={760 + i * 150} y1="40" x2={760 + i * 150} y2="860" />
        ))}
      </g>
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={784 + i * 150} y={380 + i * 90} width="104" height="58" rx="10" fill="var(--card)" fillOpacity="0.25" stroke="var(--primary)" strokeOpacity="0.1" />
      ))}
      <Route d="M 836 410 C 900 460, 930 490, 986 500 S 1080 580, 1136 590 S 1240 670, 1286 680" points={[[836, 410], [986, 500], [1136, 590], [1286, 680]]} />
    </>
  ),
  billing: () => (
    <>
      <Glow cx={1180} cy={180} r={460} color="var(--beacon)" opacity={0.1} />
      <Glow cx={1000} cy={500} r={420} color="var(--primary)" opacity={0.1} />
      <g fill="none" stroke="var(--primary)" strokeOpacity="0.18" strokeWidth="10" strokeLinecap="round">
        <path d="M 1000 420 A 170 170 0 0 1 1340 420" stroke="var(--chart-line)" />
        <path d="M 1000 420 A 170 170 0 0 1 1230 262" />
      </g>
      <g stroke="var(--chart-line)">
        {Array.from({ length: 14 }, (_, i) => (
          <line key={i} x1="40" x2="620" y1={560 + i * 22} y2={560 + i * 22} />
        ))}
      </g>
    </>
  ),
  admin: () => (
    <>
      <Glow cx={1200} cy={140} r={480} color="var(--primary)" opacity={0.12} />
      <g stroke="var(--chart-line)">
        {Array.from({ length: 30 }, (_, i) => (
          <line key={`v${i}`} x1={i * 48} x2={i * 48} y1="0" y2={H} />
        ))}
        {Array.from({ length: 19 }, (_, i) => (
          <line key={`h${i}`} x1="0" x2={W} y1={i * 48} y2={i * 48} />
        ))}
      </g>
      <path
        d="M 760 300 h 120 l 20 -50 l 26 110 l 22 -150 l 24 120 l 18 -30 h 160 l 16 -40 l 20 70 l 14 -30 h 240"
        fill="none"
        stroke="var(--runway)"
        strokeOpacity="0.35"
        strokeWidth="1.8"
        strokeLinejoin="round"

      />
    </>
  ),
  profile: () => (
    <>
      <Glow cx={1200} cy={220} r={440} color="var(--primary)" opacity={0.12} />
      <g transform="translate(1180 260)" fill="none" stroke="var(--primary)" strokeOpacity="0.18">
        <circle r="170" />
        <circle r="120" strokeDasharray="2 6" />
        {Array.from({ length: 36 }, (_, i) => {
          const a = (i * Math.PI) / 18;
          const l = i % 9 === 0 ? 22 : 9;
          return <line key={i} x1={Math.cos(a) * 170} y1={Math.sin(a) * 170} x2={Math.cos(a) * (170 - l)} y2={Math.sin(a) * (170 - l)} />;
        })}
        <path d="M 0 -150 L 18 0 L 0 150 L -18 0 Z" fill="var(--primary)" fillOpacity="0.08" />
        <path d="M -150 0 L 0 -14 L 150 0 L 0 14 Z" fill="var(--beacon)" fillOpacity="0.1" />
      </g>
      <Contours cx={160} cy={800} rings={5} />
    </>
  ),
  automation: () => (
    <>
      <Glow cx={1160} cy={200} r={480} color="var(--runway)" opacity={0.12} />
      <Contours cx={1200} cy={300} rings={7} />
      <Route d="M 700 820 L 900 620 L 1100 620 L 1300 420" points={[[900, 620], [1100, 620], [1300, 420]]} />
    </>
  ),
  auth: () => (
    <>
      <Glow cx={300} cy={200} r={520} color="var(--aurora)" opacity={0.3} />
      <Glow cx={600} cy={760} r={520} color="var(--primary)" opacity={0.3} />
      <Contours cx={420} cy={460} rings={9} step={40} />
      <Route d="M -20 760 C 200 640, 260 420, 470 360 S 700 160, 760 80" points={[[180, 660], [470, 360], [690, 140]]} />
    </>
  ),
  landing: () => (
    <>
      <Glow cx={1100} cy={160} r={640} color="var(--primary)" opacity={0.2} />
      <Glow cx={260} cy={120} r={420} color="var(--aurora)" opacity={0.14} />
      <Contours cx={1240} cy={420} rings={9} step={48} />
      <Route d="M -40 860 C 320 820, 620 860, 900 760 S 1300 420, 1500 300" points={[[420, 832], [900, 760]]} />
    </>
  ),
};

export const SceneArt = memo(function SceneArt({ variant, className }: { variant: BackgroundVariant; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className={className}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="xMidYMid slice"
      xmlns="http://www.w3.org/2000/svg"
    >
      {SCENES[variant]()}
    </svg>
  );
});

export function PageBackground({ variant }: { variant: BackgroundVariant }) {
  return (
    <div
      aria-hidden="true"
      data-bg-variant={variant}
      className="fd-backdrop pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-background"
    >
      <div className="fd-mesh absolute inset-0" />
      <div className="fd-theme-art absolute inset-0" />
      <div className="fd-texture absolute inset-0" />
      <SceneArt variant={variant} className="fd-scene absolute inset-0 h-full w-full" />
      <div className="fd-veil absolute inset-0" />
    </div>
  );
}
