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
} from 'firebase/auth'
import { auth, firebaseConfigError } from '../lib/firebase.ts'
import { AuthContext, type AuthContextValue } from './AuthContext.ts'

type AuthProviderProps = {
  children: ReactNode
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [user, setUser] = useState<AuthContextValue['user']>(null)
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
        setAuthError(null)
        setLoading(false)
      },
      (error: Error) => {
        setUser(null)
        setAuthError(error)
        setLoading(false)
      },
    )
  }, [])

  const signInWithGoogle = useCallback(async () => {
    if (!auth) {
      throw new Error(firebaseConfigError ?? 'Firebase Auth is unavailable.')
    }

    await signInWithPopup(auth, new GoogleAuthProvider())
  }, [])

  const signOut = useCallback(async () => {
    if (!auth) {
      throw new Error(firebaseConfigError ?? 'Firebase Auth is unavailable.')
    }

    await firebaseSignOut(auth)
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      emailVerified: user?.emailVerified ?? false,
      authError,
      signInWithGoogle,
      signOut,
    }),
    [user, loading, authError, signInWithGoogle, signOut],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
