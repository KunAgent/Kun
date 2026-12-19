import { createContext } from 'react'

/** Open the workbench's existing IM channel manager, not a device pairing. */
export const PhoneImContext = createContext<(() => void) | null>(null)
