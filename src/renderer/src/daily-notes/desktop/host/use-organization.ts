import { useCallback, useEffect, useRef, useState } from 'react'
import { dayWriteGuard, type DayWriteGuard } from './day-write'
import {
  EMPTY_ORGANIZATION,
  createOrganizationController,
  type OrganizationBridge,
  type OrganizationDocument,
  type OrganizationNotice
} from './organization-bridge'
import { hostCopy, organizationNoticeText } from './copy'

/**
 * Binds the organization controller to React state.
 *
 * The controller is rebuilt when the bridge or the notebook identity changes,
 * so a result from the previous notebook is dropped instead of being published
 * into the new one. Writes stay blocked while the draft is unsaved, failing or
 * from an identity that already changed under the editor.
 */
export function useDesktopOrganization(input: {
  bridge?: OrganizationBridge | null
  identity: string | null
  locale: string
  pageStatus?: string | null
  pending: boolean
  identityMismatch?: boolean
}) {
  const [document, setDocument] = useState<OrganizationDocument>(EMPTY_ORGANIZATION)
  const [notice, setNotice] = useState<OrganizationNotice | null>(null)
  const guard: DayWriteGuard = dayWriteGuard({
    pageStatus: input.pageStatus,
    pending: input.pending,
    identityMismatch: input.identityMismatch
  })
  const guardRef = useRef(guard)
  guardRef.current = guard

  const controller = useOrganizationController(input.bridge, input.identity, guardRef, setDocument, setNotice)
  useEffect(() => {
    void controller.load()
    return controller.subscribe()
  }, [controller])

  const copy = hostCopy(input.locale)
  const available = Boolean(input.bridge && input.identity)
  const clearNotice = useCallback(() => setNotice(null), [])
  return {
    document,
    guard,
    available,
    clearNotice,
    noticeText: notice ? organizationNoticeText(notice, copy) : null,
    apply: controller.apply,
    createAndSelectTaskTag: controller.createAndSelectTag,
    adopt: controller.adopt
  }
}

/**
 * One controller per (bridge, identity). A missing capability never creates a
 * controller that could report success.
 */
function useOrganizationController(
  bridge: OrganizationBridge | null | undefined,
  identity: string | null,
  guardRef: { current: DayWriteGuard },
  publish: (document: OrganizationDocument) => void,
  setNotice: (notice: OrganizationNotice) => void
) {
  const ref = useRef<ReturnType<typeof createOrganizationController> | null>(null)
  const key = `${bridge ? 'bridge' : 'none'}:${identity ?? 'none'}`
  const keyRef = useRef(key)
  if (!ref.current || keyRef.current !== key) {
    keyRef.current = key
    ref.current = createOrganizationController({
      bridge: bridge ?? null,
      scope: identity,
      canWrite: () => guardRef.current === 'ok',
      publish,
      notice: next => {
        // A missing capability is already shown by the read-only badge; do not
        // open an error for every mount.
        if (next.kind === 'unavailable') return
        setNotice(next)
      }
    })
  }
  return ref.current
}
