export const X_GROK_APP_ID = 'x'
export const X_GROK_PROVIDER_ID = 'x-grok'
export const GROK_CLI_DOCS_URL = 'https://docs.grok.com/build/whats-new#how-do-i-go-back-to-an-earlier-version'
export const GROK_CLI_MIN_VERSION = '1.0.97'
export const X_GROK_TOOL_NAMES = ['x_search_posts', 'x_get_thread', 'x_get_user'] as const

export type XGrokAuthorization = {
  id: string
  status: 'pending' | 'connected' | 'cancelled' | 'error'
  verificationUrl?: string
  userCode?: string
  errorCode?: string
}
