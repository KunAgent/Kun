const alphaVar = (name) => `color-mix(in srgb, var(${name}) calc(<alpha-value> * 100%), transparent)`

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ['selector', '[data-theme="dark"]'],
  content: [
    './src/renderer/index.html',
    './src/renderer/src/**/*.{ts,tsx}',
    './node_modules/streamdown/dist/**/*.js'
  ],
  theme: {
    extend: {
      colors: {
        accent: {
          DEFAULT: 'var(--ds-accent)',
          foreground: 'var(--ds-control-foreground)',
          soft: 'var(--ds-accent-soft)',
          // Alpha-capable accent: `bg-accent-tint/10` works, while
          // `bg-accent/10` is silently dropped (full var() colors cannot take
          // an opacity modifier in Tailwind 3.4).
          tint: 'color-mix(in srgb, var(--ds-accent) calc(<alpha-value> * 100%), transparent)'
        },
        control: {
          DEFAULT: 'var(--ds-control)',
          foreground: 'var(--ds-control-foreground)'
        },
        background: 'var(--ds-bg-canvas)',
        foreground: 'var(--ds-text)',
        border: 'var(--ds-border)',
        muted: {
          DEFAULT: 'var(--ds-surface-subtle)',
          foreground: 'var(--ds-text-muted)'
        },
        sidebar: 'var(--ds-surface-subtle)',
        primary: {
          DEFAULT: 'var(--ds-control)',
          foreground: 'var(--ds-control-foreground)'
        },
        ds: {
          // Alpha-capable via color-mix so `/NN` opacity modifiers work instead
          // of being silently dropped by Tailwind 3.4 on plain `var(...)` values.
          main: alphaVar('--ds-bg-main'),
          sidebar: alphaVar('--ds-bg-sidebar'),
          canvas: alphaVar('--ds-bg-canvas'),
          card: alphaVar('--ds-surface-card'),
          elevated: alphaVar('--ds-surface-elevated'),
          subtle: alphaVar('--ds-surface-subtle'),
          'surface-subtle': alphaVar('--ds-surface-subtle'),
          'card-muted': alphaVar('--ds-card-muted'),
          hover: alphaVar('--ds-surface-hover'),
          border: alphaVar('--ds-border'),
          'border-muted': alphaVar('--ds-border-muted'),
          'border-strong': alphaVar('--ds-border-strong'),
          ink: alphaVar('--ds-text'),
          muted: alphaVar('--ds-text-muted'),
          faint: alphaVar('--ds-text-faint'),
          focus: alphaVar('--ds-focus-ring'),
          success: alphaVar('--ds-success'),
          'success-soft': 'var(--ds-success-soft)',
          danger: alphaVar('--ds-danger'),
          'danger-soft': 'var(--ds-danger-soft)',
          'warning-soft': 'var(--ds-warning-soft)',
          'diff-added': 'var(--ds-diff-added)',
          'diff-added-soft': 'var(--ds-diff-added-soft)',
          'diff-removed': 'var(--ds-diff-removed)',
          'diff-removed-soft': 'var(--ds-diff-removed-soft)',
          skill: 'var(--ds-skill)',
          'skill-soft': 'var(--ds-skill-soft)',
          'status-success': 'var(--ds-status-success)',
          'status-danger': 'var(--ds-status-danger)',
          'status-warning': 'var(--ds-status-warning)',
          'status-running': 'var(--ds-status-running)',
          'status-muted': 'var(--ds-status-muted)',
          'status-dot-success': 'var(--ds-status-dot-success)',
          'status-dot-danger': 'var(--ds-status-dot-danger)',
          'status-dot-warning': 'var(--ds-status-dot-warning)',
          'status-dot-running': 'var(--ds-status-dot-running)',
          'status-dot-muted': 'var(--ds-status-dot-muted)',
          userbubble: 'var(--ds-bubble-user)',
          userbubbleFg: 'var(--ds-bubble-user-fg)'
        }
      },
      boxShadow: {
        composer: 'var(--ds-shadow-composer)',
        shell: 'var(--ds-shadow-shell)',
        panel: 'var(--ds-shadow-panel)'
      },
      borderRadius: {
        control: 'var(--ds-radius-control)',
        card: 'var(--ds-radius-card)',
        pill: 'var(--ds-radius-pill)',
        xl: '14px',
        '2xl': '18px',
        '3xl': '22px'
      },
      // High-opacity steps used by floating menus, popovers, toolbars and
      // sticky headers (Tailwind 3.4 only ships multiples of 5 by default).
      opacity: {
        72: '0.72',
        78: '0.78',
        82: '0.82',
        84: '0.84',
        88: '0.88',
        92: '0.92',
        94: '0.94',
        96: '0.96',
        97: '0.97',
        98: '0.98'
      }
    }
  },
  plugins: []
}
