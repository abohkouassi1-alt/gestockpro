import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { getApp } from 'firebase/app';
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  signOut,
  User as FirebaseUser,
} from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { doc, getDoc, setDoc, collection, getDocs, query, where, onSnapshot } from 'firebase/firestore';
import { auth, db, testConnection } from '../firebase/config';
import { UserModel, LocationModel } from '../types';
import { initializeGestockPro } from '../services/firebaseService';

export interface InitialAdminSetupInput {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  phone?: string;
}

interface AuthContextType {
  firebaseUser: FirebaseUser | null;
  currentUser: UserModel | null;
  currentLocation: LocationModel | null;
  allLocations: LocationModel[];
  allUsers: UserModel[];
  loading: boolean;
  dbConnected: boolean;
  permissionError: boolean;
  setPermissionError: (val: boolean) => void;
  authError: string;
  clearAuthError: () => void;
  isAuthenticated: boolean;
  loginWithEmail: (email: string, password: string) => Promise<void>;
  setupInitialSuperAdmin: (input: InitialAdminSetupInput) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  refreshUsers: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

async function tryCloudFunctionBootstrap(
  user: FirebaseUser,
  firstName: string,
  lastName: string
): Promise<UserModel | null> {
  try {
    const functions = getFunctions(getApp(), 'europe-west1');
    const callable = httpsCallable<
      { firstName: string; lastName: string; displayName: string },
      { user?: UserModel }
    >(functions, 'bootstrapSuperAdmin');
    const res = await Promise.race([
      callable({
        firstName,
        lastName,
        displayName: `${firstName} ${lastName}`,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('cloud-function-timeout')), 6000)
      ),
    ]);
    return res?.data?.user ?? null;
  } catch {
    return null;
  }
}

async function bootstrapAdminViaServerOrFirestore(
  user: FirebaseUser,
  info?: { firstName?: string; lastName?: string; phone?: string }
): Promise<{ user?: UserModel; error?: string; forbidden?: boolean }> {
  const fName = (info?.firstName || user.displayName?.split(' ')[0] || 'Super').trim();
  const lName = (info?.lastName || user.displayName?.split(' ').slice(1).join(' ') || 'ADMINISTRATEUR')
    .trim()
    .toUpperCase();
  const cleanPhone = (info?.phone || '+225 07 00 00 00 00').trim() || '+225 07 00 00 00 00';

  let serverRespondedJson = false;
  let serverLockedError: string | undefined;

  try {
    const idToken = await user.getIdToken();
    const res = await fetch('/api/auth/bootstrap-admin', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        firstName: fName,
        lastName: lName,
        phone: cleanPhone,
      }),
    });

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      serverRespondedJson = true;
      const payload = await res.json().catch(() => ({}));
      if (res.ok && payload?.user) {
        return { user: payload.user as UserModel };
      }
      if (res.status === 403 && payload?.code !== 'BOOTSTRAP_LOCKED') {
        return {
          forbidden: true,
          error: payload?.error || 'Un Super Administrateur existe déjà. Auto-inscription interdite.',
        };
      }
      if (res.status === 403 && payload?.code === 'BOOTSTRAP_LOCKED') {
        serverLockedError = payload?.error;
      } else if (res.status >= 400 && res.status < 500) {
        return {
          error: payload?.error || "Impossible d'initialiser le Super Administrateur.",
        };
      }
    }
  } catch {
    // Backend API unreachable (e.g. static hosting deployment without server.ts) -> try direct Firestore / Cloud Function
  }

  // If server REST fallback reported BOOTSTRAP_LOCKED, try Cloud Function (Admin SDK) before giving up
  if (serverLockedError) {
    const cfUser = await tryCloudFunctionBootstrap(user, fName, lName);
    if (cfUser) {
      return { user: cfUser };
    }
    return {
      forbidden: true,
      error: serverLockedError,
    };
  }

  // Direct Firestore bootstrap fallback (strictly guarded server-side by firestore.rules isBootstrapAvailable() / admins/{uid})
  try {
    const existingSnap = await getDoc(doc(db, 'users', user.uid)).catch(() => null);
    if (existingSnap && existingSnap.exists()) {
      return { user: existingSnap.data() as UserModel };
    }

    const now = new Date().toISOString();
    const email = (user.email || '').toLowerCase();
    const matricule = 'VND-00001';

    // 1. Write admins/{uid} first while isBootstrapAvailable() is true -> enables isAdmin()
    await setDoc(doc(db, 'admins', user.uid), {
      role: 'super_admin',
      email,
      createdAt: now,
    });

    // 2. Write users/{uid}
    const adminProfile: UserModel = {
      id: user.uid,
      matricule,
      firstName: fName,
      lastName: lName,
      displayName: `${fName} ${lName}`,
      email,
      phone: cleanPhone,
      role: 'super_admin',
      assignedLocationId: 'depot_principal',
      isActive: true,
      mustChangePassword: false,
      createdAt: now,
      updatedAt: now,
      createdBy: 'SYSTEM_BOOTSTRAP',
    };
    await setDoc(doc(db, 'users', user.uid), adminProfile);

    // 3. Persist counters/users last so isBootstrapAvailable() closes permanently afterwards
    await setDoc(
      doc(db, 'counters', 'users'),
      { lastSequence: 1, updatedAt: now },
      { merge: true }
    ).catch(() => {});

    return { user: adminProfile };
  } catch (fsErr: any) {
    const isPermDenied =
      fsErr?.code === 'permission-denied' || String(fsErr?.message || '').includes('permission');
    if (isPermDenied) {
      // Last automatic attempt: deployed Firebase Cloud Function (Admin SDK) if available
      const cfUser = await tryCloudFunctionBootstrap(user, fName, lName);
      if (cfUser) {
        return { user: cfUser };
      }

      return {
        forbidden: true,
        error: serverRespondedJson
          ? `Connexion Firebase Auth validée (${user.email || user.uid}), mais aucun profil actif n'existe dans Firestore (users/${user.uid}) et le verrou counters/users ou un autre administrateur bloque l'auto-initialisation.`
          : `Connexion Firebase Auth validée (${user.email || user.uid}), mais le profil Firestore users/${user.uid} est introuvable. Si aucun Super Administrateur n'existe encore dans Firestore, supprimez le document counters/users dans Firebase Console -> Firestore puis reconnectez-vous.`,
      };
    }
    return {
      error: fsErr?.message || "Impossible de vérifier ou d'initialiser le profil Super Administrateur.",
    };
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [currentUser, setCurrentUser] = useState<UserModel | null>(null);
  const [currentLocation, setCurrentLocation] = useState<LocationModel | null>(null);
  const [allLocations, setAllLocations] = useState<LocationModel[]>([]);
  const [allUsers, setAllUsers] = useState<UserModel[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [dbConnected, setDbConnected] = useState<boolean>(false);
  const [permissionError, setPermissionError] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string>('');
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);

  // Prevents onAuthStateChanged from racing against explicit login / initial setup calls
  const authFlowInProgressRef = useRef<boolean>(false);
  const initialAuthResolvedRef = useRef<boolean>(false);

  const clearAuthError = useCallback(() => setAuthError(''), []);

  // Test Firebase connectivity on mount (read-only public test doc)
  useEffect(() => {
    testConnection()
      .then((ok) => setDbConnected(ok))
      .catch(() => setDbConnected(false));
  }, []);

  const fetchUsersForProfile = useCallback(
    async (role: UserModel['role'], assignedLocationId: string) => {
      if (!auth.currentUser || auth.currentUser.isAnonymous) return;
      try {
        const isGlobalRole = role === 'super_admin' || role === 'depot_manager';
        const q = isGlobalRole
          ? collection(db, 'users')
          : query(collection(db, 'users'), where('assignedLocationId', '==', assignedLocationId || ''));
        const snap = await getDocs(q);
        const users: UserModel[] = [];
        snap.forEach((d) => users.push(d.data() as UserModel));
        users.sort((a, b) => (a.matricule || '').localeCompare(b.matricule || ''));
        setAllUsers(users);
      } catch (e: any) {
        if (e?.code === 'permission-denied' || e?.message?.includes('permission')) {
          setPermissionError(true);
        }
      }
    },
    []
  );

  const refreshUsers = useCallback(async () => {
    if (!currentUser?.role) return;
    await fetchUsersForProfile(currentUser.role, currentUser.assignedLocationId);
  }, [currentUser?.role, currentUser?.assignedLocationId, fetchUsersForProfile]);

  // Listen to locations ONLY when authenticated
  useEffect(() => {
    if (!isAuthenticated || !firebaseUser) {
      setAllLocations([]);
      return;
    }

    const unsubscribe = onSnapshot(
      collection(db, 'locations'),
      (snapshot) => {
        const locs: LocationModel[] = [];
        snapshot.forEach((d) => locs.push(d.data() as LocationModel));
        locs.sort((a, b) => a.id.localeCompare(b.id));
        setAllLocations(locs);
      },
      (error) => {
        if (error.code === 'permission-denied' || error.message.includes('permission')) {
          setPermissionError(true);
        }
      }
    );

    return () => unsubscribe();
  }, [isAuthenticated, firebaseUser?.uid]);

  // Listen to users collection in realtime scoped by role permissions
  useEffect(() => {
    if (!isAuthenticated || !firebaseUser || !currentUser) {
      setAllUsers([]);
      return;
    }

    const isGlobalRole =
      currentUser.role === 'super_admin' || currentUser.role === 'depot_manager';
    const usersQuery = isGlobalRole
      ? collection(db, 'users')
      : query(
          collection(db, 'users'),
          where('assignedLocationId', '==', currentUser.assignedLocationId)
        );

    const unsubscribe = onSnapshot(
      usersQuery,
      (snapshot) => {
        const users: UserModel[] = [];
        snapshot.forEach((d) => users.push(d.data() as UserModel));
        users.sort((a, b) => (a.matricule || '').localeCompare(b.matricule || ''));
        setAllUsers(users);

        // Keep currentUser synced in real-time (e.g., if deactivated or role updated)
        const updatedSelf = users.find((u) => u.id === firebaseUser.uid);
        if (updatedSelf) {
          if (!updatedSelf.isActive) {
            setAuthError("Votre compte vient d'être désactivé par le Super Administrateur.");
            signOut(auth).catch(() => {});
          } else {
            setCurrentUser((prev) =>
              prev && JSON.stringify(prev) === JSON.stringify(updatedSelf) ? prev : updatedSelf
            );
          }
        }
      },
      (error) => {
        if (error.code === 'permission-denied' || error.message.includes('permission')) {
          setPermissionError(true);
        }
      }
    );

    return () => unsubscribe();
  }, [isAuthenticated, firebaseUser?.uid, currentUser?.id, currentUser?.role, currentUser?.assignedLocationId]);

  const resolveAuthenticatedUser = useCallback(
    async (user: FirebaseUser | null): Promise<{ ok: boolean; error?: string }> => {
      if (!user) {
        setFirebaseUser(null);
        setCurrentUser(null);
        setCurrentLocation(null);
        setIsAuthenticated(false);
        initialAuthResolvedRef.current = true;
        setLoading(false);
        return { ok: false };
      }

      if (user.isAnonymous) {
        await signOut(auth).catch(() => {});
        setFirebaseUser(null);
        setCurrentUser(null);
        setIsAuthenticated(false);
        initialAuthResolvedRef.current = true;
        setLoading(false);
        return { ok: false };
      }

      setFirebaseUser(user);

      try {
        let userProfile: UserModel | null = null;
        const userSnap = await getDoc(doc(db, 'users', user.uid));
        if (userSnap.exists()) {
          userProfile = userSnap.data() as UserModel;
        } else {
          // Only attempt secondary lookup if this UID already has an admins/{uid} mirror
          const adminSnap = await getDoc(doc(db, 'admins', user.uid)).catch(() => null);
          if (adminSnap?.exists() && user.email) {
            try {
              const emailQuery = query(
                collection(db, 'users'),
                where('email', '==', user.email.toLowerCase())
              );
              const qSnap = await getDocs(emailQuery);
              if (!qSnap.empty) {
                userProfile = qSnap.docs[0].data() as UserModel;
              }
            } catch {
              // Fall through to bootstrap recovery
            }
          }
        }

        // If still no profile, try bootstrap (succeeds ONLY if no Super Admin exists yet or admins/{uid} is authorized)
        if (!userProfile) {
          const bootRes = await bootstrapAdminViaServerOrFirestore(user);
          if (bootRes.user) {
            userProfile = bootRes.user;
          } else {
            const msg =
              bootRes.error ||
              "Accès refusé : aucun compte collaborateur actif n'est associé à cet identifiant. Seul le Super Administrateur peut créer les comptes.";
            setAuthError(msg);
            setFirebaseUser(null);
            setCurrentUser(null);
            setIsAuthenticated(false);
            await signOut(auth).catch(() => {});
            return { ok: false, error: msg };
          }
        }

        if (userProfile.isActive !== true) {
          const msg = 'Ce compte est actuellement désactivé. Veuillez contacter le Super Administrateur.';
          setAuthError(msg);
          setFirebaseUser(null);
          setCurrentUser(null);
          setIsAuthenticated(false);
          await signOut(auth).catch(() => {});
          return { ok: false, error: msg };
        }

        await initializeGestockPro();

        setCurrentUser(userProfile);
        setIsAuthenticated(true);
        setPermissionError(false);
        setAuthError('');
        await fetchUsersForProfile(userProfile.role, userProfile.assignedLocationId);
        return { ok: true };
      } catch (err: any) {
        const isPerm = err?.code === 'permission-denied' || err?.message?.includes('permission');
        const msg = isPerm
          ? "Permissions Firestore insuffisantes (permission-denied). Vérifiez le déploiement des règles Firestore et la présence de votre profil dans la collection users."
          : err?.message || 'Erreur lors de la vérification du profil.';
        if (isPerm) {
          setPermissionError(true);
        }
        setAuthError(msg);
        setFirebaseUser(null);
        setCurrentUser(null);
        setIsAuthenticated(false);
        await signOut(auth).catch(() => {});
        return { ok: false, error: msg };
      } finally {
        initialAuthResolvedRef.current = true;
        setLoading(false);
      }
    },
    [fetchUsersForProfile]
  );

  // Auth state observer — subscribes once on mount
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (authFlowInProgressRef.current) {
        return;
      }
      await resolveAuthenticatedUser(user);
    });

    return () => unsubscribe();
  }, [resolveAuthenticatedUser]);

  // Sync currentLocation when currentUser or allLocations updates
  useEffect(() => {
    if (currentUser && allLocations.length > 0) {
      const loc = allLocations.find((l) => l.id === currentUser.assignedLocationId) || allLocations[0];
      setCurrentLocation(loc);
    }
  }, [currentUser, allLocations]);

  const loginWithEmail = async (email: string, password: string) => {
    setAuthError('');
    authFlowInProgressRef.current = true;
    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
      const res = await resolveAuthenticatedUser(cred.user);
      if (!res.ok && res.error) {
        throw new Error(res.error);
      }
    } finally {
      authFlowInProgressRef.current = false;
    }
  };

  // Dedicated one-time onboarding flow when no Super Admin exists yet
  const setupInitialSuperAdmin = async (input: InitialAdminSetupInput) => {
    setAuthError('');
    const normalizedEmail = input.email.trim().toLowerCase();
    const cleanFirst = input.firstName.trim();
    const cleanLast = input.lastName.trim().toUpperCase();
    const cleanPhone = (input.phone || '').trim();

    if (!normalizedEmail.includes('@') || input.password.length < 8) {
      throw new Error('Email valide et mot de passe de 8 caractères minimum requis.');
    }
    if (cleanFirst.length < 2 || cleanLast.length < 2) {
      throw new Error('Nom et prénom du Super Administrateur obligatoires (min. 2 caractères).');
    }

    authFlowInProgressRef.current = true;
    try {
      const cred = await createUserWithEmailAndPassword(auth, normalizedEmail, input.password);
      try {
        const bootRes = await bootstrapAdminViaServerOrFirestore(cred.user, {
          firstName: cleanFirst,
          lastName: cleanLast,
          phone: cleanPhone,
        });
        if (!bootRes.user) {
          await cred.user.delete().catch(() => {});
          await signOut(auth).catch(() => {});
          throw new Error(
            bootRes.error || "Impossible d'initialiser le premier Super Administrateur."
          );
        }

        await initializeGestockPro();
        const createdAdmin = bootRes.user;
        setFirebaseUser(cred.user);
        setCurrentUser(createdAdmin);
        setIsAuthenticated(true);
        setPermissionError(false);
        setAuthError('');
        await fetchUsersForProfile(createdAdmin.role, createdAdmin.assignedLocationId);
      } catch (innerErr) {
        await cred.user.delete().catch(() => {});
        await signOut(auth).catch(() => {});
        setFirebaseUser(null);
        setCurrentUser(null);
        setIsAuthenticated(false);
        throw innerErr;
      }
    } finally {
      authFlowInProgressRef.current = false;
      initialAuthResolvedRef.current = true;
      setLoading(false);
    }
  };

  const loginWithGoogle = async () => {
    setAuthError('');
    authFlowInProgressRef.current = true;
    try {
      const provider = new GoogleAuthProvider();
      const cred = await signInWithPopup(auth, provider);
      const res = await resolveAuthenticatedUser(cred.user);
      if (!res.ok && res.error) {
        setAuthError(res.error);
      }
    } catch (error: any) {
      setAuthError('Erreur lors de la connexion Google : ' + error.message);
    } finally {
      authFlowInProgressRef.current = false;
    }
  };

  const logout = async () => {
    try {
      await signOut(auth);
      setCurrentUser(null);
      setCurrentLocation(null);
      setIsAuthenticated(false);
      setAuthError('');
    } catch (error) {
      console.error('Logout error:', error);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        currentUser,
        currentLocation,
        allLocations,
        allUsers,
        loading,
        dbConnected,
        permissionError,
        setPermissionError,
        authError,
        clearAuthError,
        isAuthenticated,
        loginWithEmail,
        setupInitialSuperAdmin,
        loginWithGoogle,
        logout,
        refreshUsers,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
