import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  signOut,
  User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDoc, collection, getDocs, query, where, onSnapshot } from 'firebase/firestore';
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
  const bootstrapInProgressRef = useRef<boolean>(false);

  const clearAuthError = useCallback(() => setAuthError(''), []);

  // Test Firebase connectivity on mount (read-only public test doc)
  useEffect(() => {
    testConnection()
      .then((ok) => setDbConnected(ok))
      .catch(() => setDbConnected(false));
  }, []);

  const refreshUsers = useCallback(async (roleOverride?: UserModel['role'], locationOverride?: string) => {
    if (!auth.currentUser || auth.currentUser.isAnonymous) return;
    const effectiveRole = roleOverride || currentUser?.role;
    const effectiveLocation = locationOverride || currentUser?.assignedLocationId;
    if (!effectiveRole) return;

    try {
      const isGlobalRole = effectiveRole === 'super_admin' || effectiveRole === 'depot_manager';
      const q = isGlobalRole
        ? collection(db, 'users')
        : query(collection(db, 'users'), where('assignedLocationId', '==', effectiveLocation || ''));
      const snap = await getDocs(q);
      const users: UserModel[] = [];
      snap.forEach((d) => users.push(d.data() as UserModel));
      users.sort((a, b) => a.matricule.localeCompare(b.matricule));
      setAllUsers(users);
    } catch (e: any) {
      if (e?.code === 'permission-denied' || e?.message?.includes('permission')) {
        setPermissionError(true);
      }
    }
  }, [currentUser?.role, currentUser?.assignedLocationId]);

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
        users.sort((a, b) => a.matricule.localeCompare(b.matricule));
        setAllUsers(users);

        // Keep currentUser synced in real-time (e.g., if deactivated or role updated)
        const updatedSelf = users.find((u) => u.id === firebaseUser.uid);
        if (updatedSelf) {
          if (!updatedSelf.isActive) {
            setAuthError("Votre compte vient d'être désactivé par le Super Administrateur.");
            signOut(auth);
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

  // Auth state observer — starts strictly unauthenticated until Firebase Auth verifies a valid active user
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (bootstrapInProgressRef.current) {
        return;
      }

      if (!user) {
        setFirebaseUser(null);
        setCurrentUser(null);
        setCurrentLocation(null);
        setIsAuthenticated(false);
        setLoading(false);
        return;
      }

      if (user.isAnonymous) {
        await signOut(auth).catch(() => {});
        setFirebaseUser(null);
        setCurrentUser(null);
        setIsAuthenticated(false);
        setLoading(false);
        return;
      }

      setLoading(true);
      setFirebaseUser(user);

      try {
        await initializeGestockPro();

        let userProfile: UserModel | null = null;
        const userSnap = await getDoc(doc(db, 'users', user.uid));
        if (userSnap.exists()) {
          userProfile = userSnap.data() as UserModel;
        } else if (user.email) {
          const emailQuery = query(collection(db, 'users'), where('email', '==', user.email.toLowerCase()));
          const qSnap = await getDocs(emailQuery);
          if (!qSnap.empty) {
            userProfile = qSnap.docs[0].data() as UserModel;
          }
        }

        // If still no profile, check if backend bootstrap endpoint allows creating first Super Admin
        if (!userProfile) {
          const idToken = await user.getIdToken();
          const res = await fetch('/api/auth/bootstrap-admin', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              firstName: user.displayName?.split(' ')[0] || 'Super',
              lastName: user.displayName?.split(' ').slice(1).join(' ') || 'ADMINISTRATEUR',
            }),
          });

          if (res.ok) {
            const payload = await res.json();
            userProfile = payload.user as UserModel;
          } else {
            await signOut(auth);
            setFirebaseUser(null);
            setCurrentUser(null);
            setIsAuthenticated(false);
            setAuthError(
              "Accès refusé : aucun compte collaborateur actif n'est associé à cet identifiant. Seul le Super Administrateur peut créer les comptes."
            );
            setLoading(false);
            return;
          }
        }

        if (!userProfile.isActive) {
          await signOut(auth);
          setFirebaseUser(null);
          setCurrentUser(null);
          setIsAuthenticated(false);
          setAuthError(
            'Ce compte est actuellement désactivé. Veuillez contacter le Super Administrateur.'
          );
          setLoading(false);
          return;
        }

        setCurrentUser(userProfile);
        setIsAuthenticated(true);
        setPermissionError(false);
        setAuthError('');
        await refreshUsers(userProfile.role, userProfile.assignedLocationId);
      } catch (err: any) {
        if (err?.code === 'permission-denied' || err?.message?.includes('permission')) {
          setPermissionError(true);
          setAuthError(
            "Permissions Firestore insuffisantes (permission-denied). L'accès est bloqué par sécurité jusqu'au déploiement des règles Firestore."
          );
        } else {
          setAuthError(err?.message || 'Erreur lors de la vérification du profil.');
        }
        await signOut(auth).catch(() => {});
        setFirebaseUser(null);
        setCurrentUser(null);
        setIsAuthenticated(false);
      } finally {
        setLoading(false);
      }
    });

    return () => unsubscribe();
  }, [refreshUsers]);

  // Sync currentLocation when currentUser or allLocations updates
  useEffect(() => {
    if (currentUser && allLocations.length > 0) {
      const loc = allLocations.find((l) => l.id === currentUser.assignedLocationId) || allLocations[0];
      setCurrentLocation(loc);
    }
  }, [currentUser, allLocations]);

  const loginWithEmail = async (email: string, password: string) => {
    setAuthError('');
    setLoading(true);
    try {
      await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
    } catch (err: any) {
      setLoading(false);
      throw err;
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

    setLoading(true);
    bootstrapInProgressRef.current = true;
    try {
      const cred = await createUserWithEmailAndPassword(auth, normalizedEmail, input.password);
      try {
        const idToken = await cred.user.getIdToken();
        const res = await fetch('/api/auth/bootstrap-admin', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            firstName: cleanFirst,
            lastName: cleanLast,
            phone: cleanPhone,
          }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok || !payload.user) {
          await cred.user.delete().catch(() => {});
          await signOut(auth).catch(() => {});
          throw new Error(
            payload.error || "Impossible d'initialiser le premier Super Administrateur."
          );
        }

        await initializeGestockPro();
        const createdAdmin = payload.user as UserModel;
        setFirebaseUser(cred.user);
        setCurrentUser(createdAdmin);
        setIsAuthenticated(true);
        setPermissionError(false);
        setAuthError('');
        await refreshUsers(createdAdmin.role, createdAdmin.assignedLocationId);
      } catch (innerErr) {
        await cred.user.delete().catch(() => {});
        await signOut(auth).catch(() => {});
        setFirebaseUser(null);
        setCurrentUser(null);
        setIsAuthenticated(false);
        throw innerErr;
      }
    } finally {
      bootstrapInProgressRef.current = false;
      setLoading(false);
    }
  };

  const loginWithGoogle = async () => {
    setAuthError('');
    setLoading(true);
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
    } catch (error: any) {
      setLoading(false);
      setAuthError('Erreur lors de la connexion Google : ' + error.message);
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
