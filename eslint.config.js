import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'
import electronProcessBoundaries from './scripts/eslint-rules/electron-process-boundaries.mjs'
import nativeStorageAccess from './scripts/eslint-rules/native-storage-access.mjs'

const kun = { rules: { 'electron-process-boundaries': electronProcessBoundaries, 'native-storage-access': nativeStorageAccess } }

export default tseslint.config(
  {
    // Build output, deps, coverage, and nested git worktrees are not source — match at any depth
    // ('dist/**' alone misses kun/dist/**, and the .claude worktree holds a full repo copy).
    ignores: [
      '**/build/**',
      '**/dist/**',
      '**/node_modules/**',
      '**/.venv/**',
      '**/out/**',
      '**/coverage/**',
      '.cache/**',
      '.kun-design/**',
      '.kun/tmp/**',
      'artifacts/**',
      '.claude/**',
      'promo/**'
    ]
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs,ts,tsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node
      }
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      'no-async-promise-executor': 'off',
      'no-unused-vars': 'off',
      'no-useless-assignment': 'off',
      'preserve-caught-error': 'off'
    }
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      '@typescript-eslint': tseslint.plugin
    },
    languageOptions: {
      parser: tseslint.parser
    },
    rules: {
      'no-redeclare': 'off',
      'no-undef': 'off'
    }
  },
  {
    files: [
      'src/{renderer,preload,shared}/**/*.{js,mjs,cjs,ts,tsx}',
      'kun/src/contracts/**/*.{js,mjs,cjs,ts,tsx}'
    ],
    ignores: ['**/*.{test,spec,test-support}.{js,mjs,cjs,ts,tsx}', '**/{__fixtures__,testing}/**'],
    plugins: { kun },
    rules: { 'kun/electron-process-boundaries': 'error' }
  },
  {
    files: ['{src,kun/src}/**/*.{js,mjs,cjs,ts,tsx}'],
    ignores: ['**/*.{test,spec,test-support}.{js,mjs,cjs,ts,tsx}', '**/{__fixtures__,testing}/**'],
    plugins: { kun },
    rules: { 'kun/native-storage-access': 'error' }
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks
    },
    rules: {
      'react-hooks/exhaustive-deps': 'warn',
      'react-hooks/rules-of-hooks': 'error'
    }
  }
)
