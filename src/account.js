// Google sign-in and saved match history. Built into public/account.js with: npm run build
import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithCredential, signInWithPopup, signOut } from 'firebase/auth';
import { collection, deleteDoc, doc, getDocs, getFirestore, limit, orderBy, query, setDoc } from 'firebase/firestore/lite';

const config = window.FIREBASE_CONFIG;
let auth, db, user = null;
const listeners = new Set();
const matches = () => collection(db, 'users', user.uid, 'matches');

window.account = {
  enabled: !!config,
  get user() { return user && { name: user.displayName || 'Player' }; },
  onChange(fn) { listeners.add(fn); fn(); },
  // Google blocks its sign-in page inside apps, so the Android app supplies a Google ID token instead.
  signIn: async () => (window.nativeGoogleSignIn
    ? signInWithCredential(auth, GoogleAuthProvider.credential(await window.nativeGoogleSignIn()))
    : signInWithPopup(auth, new GoogleAuthProvider())),
  signOut: () => signOut(auth),
  // The match id is the document name, so saving the same match twice changes nothing.
  save: ({ id, ...match }) => setDoc(doc(matches(), id), match),
  async history() { return (await getDocs(query(matches(), orderBy('at', 'desc'), limit(100)))).docs.map((d) => d.data()); },
  async clear() { for (const d of (await getDocs(matches())).docs) await deleteDoc(d.ref); },
};
if (config) {
  const app = initializeApp(config);
  auth = getAuth(app);
  db = getFirestore(app);
  onAuthStateChanged(auth, (u) => { user = u; for (const fn of listeners) fn(); });
}
