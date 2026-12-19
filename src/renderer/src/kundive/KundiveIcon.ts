import { createLucideIcon } from 'lucide-react'

// A voice waveform inside the floating prompt, tinted like the other dock icons.
const bubble = 'M3 11.5C3 6.7 6.7 3.5 12 3.5S21 6.7 21 11.5s-3.7 8-9 8a11 11 0 0 1-3.4-.5L4 20.5l1.1-4A7.4 7.4 0 0 1 3 11.5Z'
export const KundiveIcon = createLucideIcon('KunDive', [
  ['path', { key: 'bubble', d: bubble, fill: 'currentColor', fillOpacity: '0.22' }],
  ['path', { key: 'voice', d: 'M8.5 10v3M12 7.8v7.4M15.5 9.5v4' }]
])
