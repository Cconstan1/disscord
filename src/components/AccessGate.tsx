import { useEffect, useState, type ReactNode } from 'react'
import { FirebaseError } from 'firebase/app'
import { doc, getDoc } from 'firebase/firestore'
import { db } from '../lib/firebase.ts'
import { useAuth } from '../hooks/useAuth.ts'

type AccessGateProps = {
  children: ReactNode
}

type AccessResult = {
  userId: string
  retryCount: number
  status: 'allowed' | 'denied' | 'error'
  message?: string
}

export function AccessGate({ children }: AccessGateProps) {
  const {
    user,
    loading,
    emailVerified,
    authError,
    signInWithGoogle,
    signOut,
  } = useAuth()
  const [accessResult, setAccessResult] = useState<AccessResult | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [retryCount, setRetryCount] = useState(0)
  const userId = user?.uid

  useEffect(() => {
    if (!userId || !emailVerified || authError || !db) {
      return
    }

    let active = true

    getDoc(doc(db, 'config', 'access'))
      .then(() => {
        if (active) {
          setAccessResult({ userId, retryCount, status: 'allowed' })
        }
      })
      .catch((error: unknown) => {
        if (!active) {
          return
        }

        if (error instanceof FirebaseError && error.code === 'permission-denied') {
          setAccessResult({ userId, retryCount, status: 'denied' })
          return
        }

        setAccessResult({
          userId,
          retryCount,
          status: 'error',
          message: error instanceof Error
            ? error.message
            : 'Could not verify member access.',
        })
      })

    return () => {
      active = false
    }
  }, [authError, emailVerified, retryCount, userId])

  async function runAuthAction(action: () => Promise<void>) {
    setActionError(null)
    setBusy(true)
    try {
      await action()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return <GateMessage title="Checking your session…" />
  }

  if (authError) {
    return (
      <GateMessage
        title="Sign-in is unavailable"
        message={authError.message}
      />
    )
  }

  if (!user) {
    return (
      <GateMessage
        title="Welcome to Philosophy Night"
        message="Sign in with an allowlisted Google account to continue."
      >
        <button
          className="gate-button"
          disabled={busy}
          onClick={() => void runAuthAction(signInWithGoogle)}
          type="button"
        >
          {busy ? 'Signing in…' : 'Sign in with Google'}
        </button>
        {actionError && <p className="gate-error" role="alert">{actionError}</p>}
      </GateMessage>
    )
  }

  if (!emailVerified) {
    return (
      <GateMessage
        title="Verified email required"
        message="Sign in with a Google account that has a verified email address."
      >
        <button
          className="gate-button secondary"
          disabled={busy}
          onClick={() => void runAuthAction(signOut)}
          type="button"
        >
          Sign out
        </button>
        {actionError && <p className="gate-error" role="alert">{actionError}</p>}
      </GateMessage>
    )
  }

  if (!db) {
    return (
      <GateMessage
        title="Could not verify access"
        message="Firestore is not configured."
      />
    )
  }

  const currentAccess = accessResult
    && accessResult.userId === userId
    && accessResult.retryCount === retryCount
    ? accessResult
    : null

  if (currentAccess?.status === 'error') {
    return (
      <GateMessage
        title="Could not verify access"
        message={currentAccess.message}
      >
        <button
          className="gate-button"
          onClick={() => setRetryCount((count) => count + 1)}
          type="button"
        >
          Retry
        </button>
        <button
          className="gate-button secondary"
          disabled={busy}
          onClick={() => void runAuthAction(signOut)}
          type="button"
        >
          Sign out
        </button>
        {actionError && <p className="gate-error" role="alert">{actionError}</p>}
      </GateMessage>
    )
  }

  if (!currentAccess) {
    return <GateMessage title="Verifying your membership…" />
  }

  if (currentAccess.status === 'denied') {
    return (
      <GateMessage
        title="This account is not allowlisted"
        message="Use one of the six verified member accounts configured in Firestore Rules."
      >
        <button
          className="gate-button secondary"
          disabled={busy}
          onClick={() => void runAuthAction(signOut)}
          type="button"
        >
          Sign out
        </button>
        {actionError && <p className="gate-error" role="alert">{actionError}</p>}
      </GateMessage>
    )
  }

  return children
}

type GateMessageProps = {
  title: string
  message?: string
  children?: ReactNode
}

function GateMessage({ title, message, children }: GateMessageProps) {
  return (
    <main className="gate-screen">
      <section className="gate-card" aria-live="polite">
        <div className="eyebrow"><span className="status-dot" /> PHILOSOPHY NIGHT</div>
        <h1>{title}</h1>
        {message && <p>{message}</p>}
        {children}
      </section>
    </main>
  )
}
