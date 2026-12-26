import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  initializeFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

let fbAuth = null;
let fbDb = null;
let googleProvider = null;

function handleFirestoreError(error, operationType, path) {
  const user = fbAuth?.currentUser || null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid || null,
      email: user?.email || null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId || null,
      providerInfo: (user?.providerData || []).map((p) => ({
        providerId: p.providerId || null,
        email: p.email || null,
      })),
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  if (!fbDb || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  try {
    await getDocFromServer(doc(fbDb, 'test', 'connection'));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error || '');
    if (msg.includes('permission-denied') || msg.includes('Missing or insufficient permissions')) {
      return;
    }
    if (msg.includes('the client is offline')) {
      console.warn('Firestore connection check: backend temporarily unreachable (offline mode).');
    }
  }
}

async function initFirebaseBridge() {
  try {
    const res = await fetch('/firebase-applet-config.json', { cache: 'no-store' });
    if (!res.ok) return false;
    const cfg = await res.json();
    if (!cfg || !cfg.projectId || cfg.projectId === 'remixed-project-id') return false;
    const app = getApps().length ? getApp() : initializeApp(cfg);
    fbAuth = getAuth(app);
    const dbId = cfg.firestoreDatabaseId || undefined;
    try {
      fbDb = initializeFirestore(app, { experimentalAutoDetectLongPolling: true }, dbId);
    } catch {
      fbDb = getFirestore(app, dbId);
    }
    googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    if (typeof window !== 'undefined') {
      void testConnection();
    }
    return true;
  } catch {
    return false;
  }
}

const readyPromise = initFirebaseBridge();
window.__firebaseAuthReadyPromise = readyPromise;

window.__verifyGoogleGmailPopup = async () => {
  const ready = await readyPromise;
  if (!ready || !fbAuth || !googleProvider) {
    throw new Error('Google verification service is unavailable.');
  }
  const cred = await signInWithPopup(fbAuth, googleProvider);
  const user = cred.user;
  if (!user || !user.email || !user.emailVerified) {
    throw new Error('Google account email is not verified.');
  }
  const idToken = await user.getIdToken(true);
  if (fbDb) {
    const path = `users/${user.uid}/private/verification`;
    const ref = doc(fbDb, 'users', user.uid, 'private', 'verification');
    try {
      const snap = await getDoc(ref);
      const displayName = String(user.displayName || '').trim().slice(0, 100);
      if (!snap.exists()) {
        await setDoc(ref, {
          uid: user.uid,
          email: user.email,
          emailVerified: true,
          provider: 'google.com',
          displayName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          email: user.email,
          displayName,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      console.warn('Firestore verification audit skipped:', error instanceof Error ? error.message : String(error));
    }
  }
  return {
    uid: user.uid,
    email: user.email.toLowerCase(),
    emailVerified: Boolean(user.emailVerified),
    name: String(user.displayName || '').trim(),
    idToken,
  };
};

window.__clearFirebaseVerifySession = async () => {
  if (!fbAuth) return;
  try {
    await signOut(fbAuth);
  } catch {
    // ignore signOut errors
  }
};
