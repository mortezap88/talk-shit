import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, googleProvider } from './firebase';
import { firestoreWorkspaceStore } from './firestoreStore';
import { talkApi } from '../api/talkClient';

const LOCAL_MODE_SESSION_KEY = 'talk_local_mode_v1';

interface FirebaseAuthContextValue {
  user: User | null;
  isAuthReady: boolean;
  isSigningIn: boolean;
  authError: string | null;
  localMode: boolean;
  signInWithGoogle: () => Promise<void>;
  signOutUser: () => Promise<void>;
  enterLocalMode: () => void;
  clearAuthError: () => void;
}

const FirebaseAuthContext = createContext<FirebaseAuthContextValue | null>(null);

export function formatFirebaseAuthError(
  err: unknown,
  hostname?: string
): { message: string | null; isExpectedUserAction: boolean } {
  const authErr = err as { code?: string; message?: string };
  const code = authErr?.code;
  const host = hostname || (typeof window !== 'undefined' ? window.location.hostname : 'this domain');

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return { message: null, isExpectedUserAction: true };
  }
  if (code === 'auth/popup-blocked') {
    return {
      message:
        'Sign-in popup was blocked by your browser. Allow popups for this site and try again, or continue in Local Browser Mode below.',
      isExpectedUserAction: true,
    };
  }
  if (code === 'auth/unauthorized-domain') {
    return {
      message: `Domain "${host}" is not authorized in Firebase Authentication. Add it under Authorized Domains in Firebase Console, or continue in Local Browser Mode below.`,
      isExpectedUserAction: true,
    };
  }
  if (code === 'auth/internal-error') {
    return {
      message: `Firebase sign-in hit an internal error on "${host}". Check that "${host}" is listed in Firebase Auth Authorized Domains and that no ad-blocker, tracking shield, or proxy/VPN is blocking apis.google.com or firebaseapp.com.`,
      isExpectedUserAction: false,
    };
  }
  return {
    message: err instanceof Error ? err.message : 'Google sign-in failed.',
    isExpectedUserAction: false,
  };
}

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [localMode, setLocalMode] = useState<boolean>(() => {
    try {
      return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(LOCAL_MODE_SESSION_KEY) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    void auth.authStateReady?.().catch(() => {});

    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      if (nextUser) {
        try {
          await firestoreWorkspaceStore.ensureUserInitialized(nextUser);
          talkApi.setFirebaseUser(nextUser.uid);
          try {
            sessionStorage.removeItem(LOCAL_MODE_SESSION_KEY);
          } catch {
            // ignore storage errors
          }
          setLocalMode(false);
          setUser(nextUser);
          setAuthError(null);
        } catch (err) {
          talkApi.setFirebaseUser(null);
          setUser(null);
          setAuthError(
            err instanceof Error ? err.message : 'Failed to initialize your Firebase workspace.'
          );
        } finally {
          setIsAuthReady(true);
        }
      } else {
        talkApi.setFirebaseUser(null);
        setUser(null);
        setIsAuthReady(true);
      }
    });

    return () => unsubscribe();
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const authErr = err as { code?: string };
      const { message, isExpectedUserAction } = formatFirebaseAuthError(err);
      if (isExpectedUserAction) {
        if (message) {
          console.warn('[Firebase Auth] Google sign-in notice:', authErr?.code);
        }
      } else {
        console.warn('[Firebase Auth] Google sign-in error:', authErr?.code, err);
      }
      setAuthError(message);
    } finally {
      setIsSigningIn(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    setAuthError(null);
    try {
      sessionStorage.removeItem(LOCAL_MODE_SESSION_KEY);
    } catch {
      // ignore
    }
    setLocalMode(false);
    talkApi.setFirebaseUser(null);
    await signOut(auth);
  }, []);

  const enterLocalMode = useCallback(() => {
    setAuthError(null);
    talkApi.setFirebaseUser(null);
    try {
      sessionStorage.setItem(LOCAL_MODE_SESSION_KEY, '1');
    } catch {
      // ignore
    }
    setLocalMode(true);
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  return (
    <FirebaseAuthContext.Provider
      value={{
        user,
        isAuthReady,
        isSigningIn,
        authError,
        localMode,
        signInWithGoogle,
        signOutUser,
        enterLocalMode,
        clearAuthError,
      }}
    >
      {children}
    </FirebaseAuthContext.Provider>
  );
}

export function useFirebaseAuth(): FirebaseAuthContextValue {
  const ctx = useContext(FirebaseAuthContext);
  if (!ctx) {
    throw new Error('useFirebaseAuth must be used inside FirebaseProvider');
  }
  return ctx;
}
