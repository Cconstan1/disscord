import { createContext } from 'react'
import type { User } from 'firebase/auth'

export type AuthContextValue = {
  user: User | null
  loading: boolean
  emailVerified: boolean
  authError: Error | null
  preferredDisplayName: string
  signInWithGoogle: () => Promise<void>
  signOut: () => Promise<void>
  savePreferredDisplayName: (displayName: string) => Promise<void>
}

export const AuthContext = createContext<AuthContextValue | null>(null)
