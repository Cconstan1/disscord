import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile,
} from 'firebase/auth'
import { auth, firebaseConfigError } from '../lib/firebase.ts'
import { AuthContext, type AuthContextValue } from './AuthContext.ts'

type AuthProviderProps = {
  children: ReactNode
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [user, setUser] = useState<AuthContextValue['user']>(null)
  const [preferredDisplayName, setPreferredDisplayName] = useState('')
  const [loading, setLoading] = useState(auth !== null)
  const [authError, setAuthError] = useState<Error | null>(
    auth ? null : new Error(firebaseConfigError ?? 'Firebase Auth is unavailable.'),
  )

  useEffect(() => {
    if (!auth) {
      return
    }

    return onAuthStateChanged(
      auth,
      (nextUser) => {
        setUser(nextUser)
        setPreferredDisplayName(nextUser?.displayName ?? '')
        setAuthError(null)
        setLoading(false)
      },
      (error: Error) => {
        setUser(null)
        setPreferredDisplayName('')
        setAuthError(error)
        setLoading(false)
      },
    )
  }, [])

  const signInWithGoogle = useCallback(async () => {
    if (!auth) {
      throw new Error(firebaseConfigError ?? 'Firebase Auth is unavailable.')
    }

    const provider = new GoogleAuthProvider()
    provider.setCustomParameters({ prompt: 'select_account' })
    await signInWithPopup(auth, provider)
  }, [])

  const signOut = useCallback(async () => {
    if (!auth) {
      throw new Error(firebaseConfigError ?? 'Firebase Auth is unavailable.')
    }

    await firebaseSignOut(auth)
  }, [])

  const savePreferredDisplayName = useCallback(async (displayName: string) => {
    const normalizedName = displayName.trim()
    if (!normalizedName || normalizedName.length > 80) {
      throw new Error('Display names must be between 1 and 80 characters.')
    }

    const currentUser = auth?.currentUser
    if (!currentUser) {
      throw new Error('Sign in before changing your display name.')
    }

    await updateProfile(currentUser, { displayName: normalizedName })
    setPreferredDisplayName(normalizedName)
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      emailVerified: user?.emailVerified ?? false,
      authError,
      preferredDisplayName,
      signInWithGoogle,
      signOut,
      savePreferredDisplayName,
    }),
    [
      user,
      loading,
      authError,
      preferredDisplayName,
      signInWithGoogle,
      signOut,
      savePreferredDisplayName,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
