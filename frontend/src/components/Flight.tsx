import { useId } from 'react';
export function Flight({ small = false }: { small?: boolean }) {
  const id = useId().replace(/:/g, '');
  return (
    <div
      className={'flight ' + (small ? 'mini' : '')}
      aria-hidden="true"
      onPointerMove={(e) => {
        if (
          e.pointerType !== 'mouse' ||
          !matchMedia(
            '(prefers-reduced-motion: no-preference) and (hover:hover) and (min-width: 960px)',
          ).matches ||
          navigator.hardwareConcurrency <= 2
        )
          return;
        const el = e.currentTarget,
          box = el.getBoundingClientRect();
        el.style.setProperty('--tilt', ((e.clientX - box.left) / box.width - 0.5) * 28 + 'deg');
        el.style.setProperty('--pitch', (0.5 - (e.clientY - box.top) / box.height) * 26 + 'deg');
      }}
      onPointerLeave={(e) => {
        e.currentTarget.removeAttribute('style');
      }}
    >
      <svg viewBox="0 0 400 300" className="orbit">
        <g fill="none" stroke="currentColor">
          <ellipse
            cx="200"
            cy="150"
            rx="185"
            ry="85"
            transform="rotate(-21 200 150)"
            opacity=".35"
          />
          <circle cx="200" cy="150" r="117" strokeDasharray="2 8" opacity=".7" />
          <path
            d="M-5 217C95 290 135 183 76 191S86 275 204 157"
            strokeWidth="2"
            strokeDasharray="5 6"
          />
        </g>
        <circle cx="68" cy="129" r="7" fill="#5eead4" />
        <circle cx="322" cy="168" r="10" fill="#ffb662" />
        <path
          fill="currentColor"
          d="m96 52 5 14 14 5-14 5-5 14-5-14-14-5 14-5zM286 201l4 11 11 4-11 4-4 11-4-11-11-4 11-4z"
        />
      </svg>
      <svg viewBox="0 0 400 300" className="plane">
        <defs>
          <linearGradient id={id} x2=".9" y2="1">
            <stop stopColor="#fff" />
            <stop offset="1" stopColor="#adcbff" />
          </linearGradient>
        </defs>
        <path fill="#5c65d4" d="M159 156 181 235 315 45Z" />
        <path fill="#223281" d="m181 235 17-62 46 17z" />
        <path fill={'url(#' + id + ')'} d="M65 127 315 45 159 156Z" />
        <path fill="#91a7ff" d="M159 156 315 45 189 171 181 235Z" />
        <path fill="#edf7ff" d="M189 171 315 45 253 245Z" />
        <path fill="#c8d9ff" d="M189 171 315 45 253 192Z" />
        <path fill="#fff" d="M65 127 315 45 113 142Z" />
      </svg>
    </div>
  );
}
