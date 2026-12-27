/** Local, static illustrations only. Never load artwork supplied by a plugin. */
export const dialogArt = {
  theme: `<svg class='art' viewBox='0 0 56 56' aria-hidden='true'>
    <defs>
    <linearGradient id='sky' x2='.45' y2='1'>
    <stop stop-color='#172747'/>
    <stop offset='1' stop-color='#526eb0'/>
    </linearGradient>
    </defs>
    <rect width='56' height='56' fill='url(#sky)'/>
    <path fill='#f3f8ff' d='M30 9a12 12 0 1 0 12 17A14 14 0 0 1 30 9Z'/>
    <path fill='#c1d9ff' d='m12 15 1 3 3 1-3 1-1 3-1-3-3-1 3-1zM41 8l.8 2.2L44 11l-2.2.8L41 14l-.8-2.2L38 11l2.2-.8z'/>
    <path fill='#829ee0' d='M0 38 13 30 34 42 47 33 56 36V56H0Z'/>
    <path fill='#344d88' d='M0 45 18 39 28 42 48 29 56 33V56H0Z'/>
    <path fill='#21355c' d='m0 37 11 3 20 9 25-8v15H0Z'/>
    <path stroke='#accaff' opacity='.64' stroke-width='.9' d='m0 37 11 3 20 9 25-8M28 42l20-13 8 4'/>
    </svg>`,
  worker: `<svg viewBox='0 0 56 56' class='art'>
    <defs>
    <linearGradient id='teal' x2='.4' y2='1'>
    <stop stop-color='#255c68'/>
    <stop offset='1' stop-color='#0b323f'/>
    </linearGradient>
    </defs>
    <rect width='56' height='56' fill='url(#teal)'/>
    <g fill='#7de7d9'>
    <path opacity='.38' d='M23 15 0 2v26zM33 15 56 2v26z'/>
    <path d='M0 46q8-6 19-1t21 0q10-5 16-1v12H0Z' opacity='.32'/>
    <path d='M0 48q9-5 22 1t22-1q6-2 12 0v8H0Z' opacity='.5'/>
    </g>
    <path fill='#ebfffe' d='m22 40 3-18h6l3 18zm1-28 5-4 5 4v7H23z'/>
    <path fill='#173d4f' d='M26 14h4v4h-4zM24 28h8v3h-8z'/>
    <path stroke='#99eee0' stroke-width='2' d='M21 21h14M19 41h18'/>
    </svg>`,
  panel: `<svg viewBox='0 0 56 56' class='art'>
    <defs>
    <linearGradient id='sky' x2='.5' y2='1'>
    <stop stop-color='#7768eb'/>
    <stop offset='1' stop-color='#4b3fb0'/>
    </linearGradient>
    </defs>
    <rect width='56' height='56' fill='url(#sky)'/>
    <g stroke='#fff' stroke-width='2.4'>
    <path d='m10 34 18 10 18-10' opacity='.5'/>
    <path d='m10 27 18 10 18-10' opacity='.8'/>
    <path d='m10 20 18-10 18 10-18 10z' fill='#fff' fill-opacity='.12'/>
    </g>
    </svg>`,
  import: `<svg viewBox='0 0 56 56' class='art'>
    <path fill='#9dcaff' d='M9 18q0-4 4-4h9l5 5h16q4 0 4 4v17q0 4-4 4H13q-4 0-4-4Z'/>
    <path fill='#3985eb' d='M8 25q0-3 4-3h32q4 0 4 3l-2 15q0 4-4 4H14q-4 0-4-4Z'/>
    <path d='M28 26v12m-5-5 5 5 5-5' stroke='#fff' stroke-width='2.4'/>
    </svg>`
} as const
