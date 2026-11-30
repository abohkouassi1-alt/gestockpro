import React, { useState, useMemo } from 'react';
import {
  Users,
  UserPlus,
  KeyRound,
  Building2,
  Store,
  CheckCircle2,
  Copy,
  X,
  Lock,
  UserX,
  UserCheck,
  Search,
  Edit3,
  AlertTriangle,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { UserModel, UserRole, LocationModel } from '../types';
import {
  createUserAccount,
  updateUserAccount,
  resetUserPasswordByAdmin,
  toggleUserStatus,
  formatDateAbidjan,
  getNextEmployeeMatricule,
} from '../services/firebaseService';
import {
  validateStaffPayload,
  canActorModifyUserRoleOrLocation,
  ROLE_PERMISSIONS,
} from '../utils/rbac';

interface PersonnelViewProps {
  locations: LocationModel[];
}

const ITEMS_PER_PAGE = 8;

export const PersonnelView: React.FC<PersonnelViewProps> = ({ locations }) => {
  const { currentUser, allUsers, refreshUsers } = useAuth();

  // Search, Filters & Pagination
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [currentPage, setCurrentPage] = useState(1);

  // Feedback banner
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Create Modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [previewMatricule, setPreviewMatricule] = useState('VND-00001');
  const [newLastName, setNewLastName] = useState('');
  const [newFirstName, setNewFirstName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('boutique_lead_seller');
  const [newLocationId, setNewLocationId] = useState('boutique_1');
  const [newIsActive, setNewIsActive] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [modalError, setModalError] = useState('');

  // Edit Modal state
  const [editingUser, setEditingUser] = useState<UserModel | null>(null);
  const [editLastName, setEditLastName] = useState('');
  const [editFirstName, setEditFirstName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('boutique_lead_seller');
  const [editLocationId, setEditLocationId] = useState('boutique_1');
  const [editIsActive, setEditIsActive] = useState(true);

  // Created Credentials Modal
  const [createdCredentials, setCreatedCredentials] = useState<{
    user: UserModel;
    password: string;
    adminSdkSynced?: boolean;
  } | null>(null);

  // Reset Password Modal
  const [resetTarget, setResetTarget] = useState<UserModel | null>(null);
  const [resetMode, setResetMode] = useState<'AUTO' | 'CUSTOM'>('AUTO');
  const [customPassword, setCustomPassword] = useState('');
  const [resetResult, setResetResult] = useState<{
    user: UserModel;
    newPassword: string;
    adminSdkSynced?: boolean;
    note?: string;
  } | null>(null);

  // Status Toggle Confirmation Modal
  const [statusTarget, setStatusTarget] = useState<UserModel | null>(null);
  const [statusReason, setStatusReason] = useState('');

  const [copied, setCopied] = useState(false);

  const defaultLocations = useMemo(() => {
    if (locations.length > 0) return locations;
    return [
      { id: 'depot_principal', name: 'Dépôt Principal — Zone Industrielle', type: 'DEPOT', address: '', phone: '', isActive: true, createdAt: '' },
      { id: 'boutique_1', name: 'Boutique 1 — Plateau Centre', type: 'BOUTIQUE', address: '', phone: '', isActive: true, createdAt: '' },
      { id: 'boutique_2', name: 'Boutique 2 — Cocody Angré', type: 'BOUTIQUE', address: '', phone: '', isActive: true, createdAt: '' },
    ] as LocationModel[];
  }, [locations]);

  const filteredUsers = useMemo(() => {
    return allUsers.filter((u) => {
      const q = searchTerm.trim().toLowerCase();
      const matchSearch =
        !q ||
        u.displayName?.toLowerCase().includes(q) ||
        u.email?.toLowerCase().includes(q) ||
        u.matricule?.toLowerCase().includes(q) ||
        u.phone?.toLowerCase().includes(q);
      const matchRole = roleFilter === 'ALL' || u.role === roleFilter;
      const matchStatus =
        statusFilter === 'ALL' ||
        (statusFilter === 'ACTIVE' && u.isActive) ||
        (statusFilter === 'INACTIVE' && !u.isActive);
      return matchSearch && matchRole && matchStatus;
    });
  }, [allUsers, searchTerm, roleFilter, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / ITEMS_PER_PAGE));
  const paginatedUsers = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    return filteredUsers.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredUsers, currentPage]);

  if (currentUser?.role !== 'super_admin') {
    return (
      <div className="p-8 text-center text-slate-500 max-w-md mx-auto my-12 bg-white rounded-2xl border border-red-200 shadow-sm">
        <Lock className="w-12 h-12 mx-auto text-red-500 mb-3" />
        <h2 className="text-lg font-bold text-slate-900">Accès Restreint</h2>
        <p className="text-xs mt-1">
          La gestion des comptes collaborateurs, des rôles et des mots de passe est strictement réservée au Super Administrateur.
        </p>
      </div>
    );
  }

  const getAllowedLocationsForRole = (role: UserRole): LocationModel[] => {
    if (role === 'depot_manager' || role === 'depot_seller') {
      return defaultLocations.filter((l) => l.id === 'depot_principal');
    }
    if (role === 'boutique_lead_seller') {
      return defaultLocations.filter((l) => l.id !== 'depot_principal');
    }
    return defaultLocations;
  };

  const handleOpenAdd = async () => {
    setModalError('');
    setNewLastName('');
    setNewFirstName('');
    setNewEmail('');
    setNewPhone('');
    setNewRole('boutique_lead_seller');
    setNewLocationId('boutique_1');
    setNewIsActive(true);
    const mat = await getNextEmployeeMatricule();
    setPreviewMatricule(mat);
    setShowAddModal(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    setModalError('');

    const payload = {
      lastName: newLastName.trim().toUpperCase(),
      firstName: newFirstName.trim(),
      email: newEmail.trim().toLowerCase(),
      phone: newPhone.trim(),
      role: newRole,
      assignedLocationId: newLocationId,
      isActive: newIsActive,
    };

    const validation = validateStaffPayload(payload);
    if (!validation.valid) {
      setModalError(validation.error || 'Données invalides.');
      return;
    }

    try {
      setIsSubmitting(true);
      const res = await createUserAccount(payload, currentUser);
      setShowAddModal(false);
      setCreatedCredentials({
        user: res.user,
        password: res.generatedPassword,
        adminSdkSynced: res.adminSdkSynced,
      });
      setFeedback({
        type: 'success',
        message: `Collaborateur ${res.user.displayName} (${res.user.matricule}) créé avec succès.`,
      });
      await refreshUsers();
    } catch (err: any) {
      setModalError(err.message || 'Erreur lors de la création.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenEdit = (user: UserModel) => {
    setModalError('');
    setEditingUser(user);
    setEditLastName(user.lastName || user.displayName.split(' ').slice(1).join(' ') || '');
    setEditFirstName(user.firstName || user.displayName.split(' ')[0] || '');
    setEditPhone(user.phone || '');
    setEditRole(user.role);
    setEditLocationId(user.assignedLocationId);
    setEditIsActive(user.isActive);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || !editingUser) return;
    setModalError('');

    const guard = canActorModifyUserRoleOrLocation(currentUser, editingUser.id, {
      role: editRole,
      assignedLocationId: editLocationId,
      isActive: editIsActive,
    });
    if (!guard.allowed) {
      setModalError(guard.error || 'Opération interdite.');
      return;
    }

    const validation = validateStaffPayload({
      lastName: editLastName,
      firstName: editFirstName,
      email: editingUser.email,
      phone: editPhone,
      role: editRole,
      assignedLocationId: editLocationId,
      isActive: editIsActive,
    });
    if (!validation.valid) {
      setModalError(validation.error || 'Données invalides.');
      return;
    }

    try {
      setIsSubmitting(true);
      await updateUserAccount(
        editingUser.id,
        {
          lastName: editLastName.trim().toUpperCase(),
          firstName: editFirstName.trim(),
          phone: editPhone.trim(),
          role: editRole,
          assignedLocationId: editLocationId,
          isActive: editIsActive,
        },
        currentUser
      );
      setEditingUser(null);
      setFeedback({
        type: 'success',
        message: `Profil de ${editingUser.matricule} mis à jour et journalisé.`,
      });
      await refreshUsers();
    } catch (err: any) {
      setModalError(err.message || 'Erreur lors de la mise à jour.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenResetModal = (user: UserModel) => {
    setModalError('');
    setResetTarget(user);
    setResetMode('AUTO');
    setCustomPassword('');
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || !resetTarget) return;
    setModalError('');

    if (resetMode === 'CUSTOM' && customPassword.trim().length < 8) {
      setModalError('Le mot de passe personnalisé doit comporter au moins 8 caractères.');
      return;
    }

    try {
      setIsSubmitting(true);
      const res = await resetUserPasswordByAdmin(
        resetTarget.id,
        currentUser,
        resetMode === 'CUSTOM' ? customPassword.trim() : undefined
      );
      const targetUser = resetTarget;
      setResetTarget(null);
      setResetResult({
        user: targetUser,
        newPassword: res.temporaryPassword,
        adminSdkSynced: res.adminSdkSynced,
        note: res.note,
      });
      setFeedback({
        type: 'success',
        message: `Mot de passe réinitialisé pour ${targetUser.displayName} (${targetUser.matricule}).`,
      });
      await refreshUsers();
    } catch (err: any) {
      setModalError(err.message || 'Erreur lors de la réinitialisation.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmToggleStatus = async () => {
    if (!currentUser || !statusTarget) return;
    const guard = canActorModifyUserRoleOrLocation(currentUser, statusTarget.id, {
      isActive: !statusTarget.isActive,
    });
    if (!guard.allowed) {
      setFeedback({ type: 'error', message: guard.error || 'Action refusée.' });
      setStatusTarget(null);
      setStatusReason('');
      return;
    }

    try {
      setIsSubmitting(true);
      const nextActive = !statusTarget.isActive;
      await toggleUserStatus(
        statusTarget.id,
        nextActive,
        currentUser,
        statusReason.trim() || undefined
      );
      setFeedback({
        type: 'success',
        message: `Compte ${statusTarget.matricule} ${nextActive ? 'réactivé' : 'désactivé'} avec succès.`,
      });
      setStatusTarget(null);
      setStatusReason('');
      await refreshUsers();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Erreur lors du changement de statut.' });
      setStatusTarget(null);
      setStatusReason('');
    } finally {
      setIsSubmitting(false);
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const getRoleBadge = (role: UserRole) => {
    switch (role) {
      case 'super_admin':
        return { label: 'Super Administrateur', cls: 'bg-red-100 text-red-800 border-red-200' };
      case 'depot_manager':
        return { label: 'Manager du Dépôt', cls: 'bg-blue-100 text-blue-800 border-blue-200' };
      case 'boutique_lead_seller':
        return { label: 'Vendeur Principal', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
      case 'depot_seller':
        return { label: 'Vendeur du Dépôt', cls: 'bg-amber-100 text-amber-800 border-amber-200' };
    }
  };

  const activeCount = allUsers.filter((u) => u.isActive).length;
  const inactiveCount = allUsers.length - activeCount;

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              Personnel & Comptes d'Accès
            </h1>
            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-red-100 text-red-800 border border-red-200">
              Réservé Super Admin
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Création serveur Firebase Auth + Custom Claims • Matricules VND-00001 • Aucun mot de passe stocké en clair
          </p>
        </div>

        <button
          onClick={handleOpenAdd}
          className="flex items-center justify-center gap-2 bg-gradient-to-r from-red-600 to-red-700 hover:from-red-700 hover:to-red-800 text-white px-4 py-2.5 rounded-xl text-xs font-bold shadow-md shadow-red-600/20 transition cursor-pointer active:scale-95"
        >
          <UserPlus className="w-4 h-4" />
          <span>Créer un Collaborateur</span>
        </button>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-center gap-2 font-semibold">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            onClick={() => setFeedback(null)}
            className="text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-slate-500 font-semibold">Effectif Enregistré</p>
            <p className="text-2xl font-black text-slate-900 mt-1">{allUsers.length}</p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <Users className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-slate-500 font-semibold">Comptes Actifs</p>
            <p className="text-2xl font-black text-emerald-700 mt-1">{activeCount}</p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <ShieldCheck className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-slate-500 font-semibold">Comptes Désactivés</p>
            <p className="text-2xl font-black text-red-600 mt-1">{inactiveCount}</p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center">
            <UserX className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Search & Filters Bar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              setCurrentPage(1);
            }}
            placeholder="Rechercher par nom, prénom, matricule VND-, email..."
            className="w-full pl-9 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={roleFilter}
            onChange={(e) => {
              setRoleFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-semibold text-slate-700"
          >
            <option value="ALL">Tous les rôles</option>
            <option value="super_admin">Super Administrateur</option>
            <option value="depot_manager">Manager du Dépôt</option>
            <option value="boutique_lead_seller">Vendeur Principal</option>
            <option value="depot_seller">Vendeur du Dépôt</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-semibold text-slate-700"
          >
            <option value="ALL">Tous les statuts</option>
            <option value="ACTIVE">Actifs</option>
            <option value="INACTIVE">Désactivés</option>
          </select>
        </div>
      </div>

      {/* Staff Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-3 px-4">Matricule</th>
                <th className="py-3 px-4">Nom & Prénom</th>
                <th className="py-3 px-4">Email & Téléphone</th>
                <th className="py-3 px-4">Rôle Attribué</th>
                <th className="py-3 px-4">Affectation</th>
                <th className="py-3 px-4">Création</th>
                <th className="py-3 px-4 text-center">Statut</th>
                <th className="py-3 px-4 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedUsers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    Aucun collaborateur ne correspond à votre recherche.
                  </td>
                </tr>
              ) : (
                paginatedUsers.map((u) => {
                  const loc = defaultLocations.find((l) => l.id === u.assignedLocationId);
                  const badge = getRoleBadge(u.role);
                  const isSelf = u.id === currentUser.id;

                  return (
                    <tr key={u.id} className="hover:bg-slate-50/80 transition">
                      <td className="py-3 px-4 font-mono font-black text-blue-700 whitespace-nowrap">
                        {u.matricule}
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-bold text-slate-900">
                          {u.lastName ? `${u.lastName} ${u.firstName}` : u.displayName}
                        </p>
                        {u.mustChangePassword && (
                          <span className="text-[10px] text-amber-700 font-semibold">
                            Mot de passe provisoire actif
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-mono text-slate-700">{u.email}</p>
                        <p className="text-[10px] text-slate-400">{u.phone}</p>
                      </td>
                      <td className="py-3 px-4">
                        <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] border ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5 font-medium text-slate-800">
                          {u.assignedLocationId === 'depot_principal' ? (
                            <Building2 className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                          ) : (
                            <Store className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          )}
                          <span>{loc?.name || u.assignedLocationId}</span>
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {u.createdAt ? formatDateAbidjan(u.createdAt) : '—'}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                            u.isActive
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-red-100 text-red-800'
                          }`}
                        >
                          {u.isActive ? 'Actif' : 'Désactivé'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => handleOpenEdit(u)}
                            title="Modifier les informations ou l'affectation"
                            className="p-1.5 text-slate-500 hover:text-blue-700 bg-slate-50 rounded-lg hover:bg-blue-50 transition cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>

                          <button
                            onClick={() => handleOpenResetModal(u)}
                            title="Réinitialiser ou modifier le mot de passe"
                            className="p-1.5 text-slate-500 hover:text-amber-700 bg-slate-50 rounded-lg hover:bg-amber-50 transition cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                          </button>

                          {!isSelf && (
                            <button
                              onClick={() => {
                                setStatusReason('');
                                setStatusTarget(u);
                              }}
                              title={u.isActive ? 'Désactiver le compte' : 'Réactiver le compte'}
                              className={`p-1.5 rounded-lg transition cursor-pointer ${
                                u.isActive
                                  ? 'text-slate-500 hover:text-red-600 bg-slate-50 hover:bg-red-50'
                                  : 'text-slate-500 hover:text-emerald-600 bg-slate-50 hover:bg-emerald-50'
                              }`}
                            >
                              {u.isActive ? (
                                <UserX className="w-3.5 h-3.5" />
                              ) : (
                                <UserCheck className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {filteredUsers.length > ITEMS_PER_PAGE && (
          <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
            <span>
              Page <strong>{currentPage}</strong> sur <strong>{totalPages}</strong> ({filteredUsers.length} comptes)
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal: Create User */}
      {showAddModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 text-xs max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="font-bold text-slate-900 text-base">Nouveau Collaborateur</h3>
                <p className="text-xs text-slate-500">
                  Matricule auto-généré :{' '}
                  <span className="font-mono font-bold text-blue-700">{previewMatricule}</span>
                </p>
              </div>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalError && (
              <div className="mt-3 p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{modalError}</span>
              </div>
            )}

            <form onSubmit={handleCreateSubmit} className="space-y-3.5 pt-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Nom *</label>
                  <input
                    type="text"
                    required
                    value={newLastName}
                    onChange={(e) => setNewLastName(e.target.value)}
                    placeholder="Ex: KOFFI"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs uppercase"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Prénom *</label>
                  <input
                    type="text"
                    required
                    value={newFirstName}
                    onChange={(e) => setNewFirstName(e.target.value)}
                    placeholder="Ex: Emmanuel"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Email professionnel *</label>
                  <input
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="emmanuel.koffi@gestockpro.ci"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Téléphone *</label>
                  <input
                    type="tel"
                    required
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    placeholder="+225 07 12 34 56 78"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Rôle et Habilitation *</label>
                <select
                  value={newRole}
                  onChange={(e) => {
                    const r = e.target.value as UserRole;
                    setNewRole(r);
                    if (r === 'depot_manager' || r === 'depot_seller') {
                      setNewLocationId('depot_principal');
                    } else if (r === 'boutique_lead_seller' && newLocationId === 'depot_principal') {
                      setNewLocationId('boutique_1');
                    }
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
                >
                  <option value="boutique_lead_seller">
                    Vendeur Principal Boutique (Accès boutique + validation transferts)
                  </option>
                  <option value="depot_seller">
                    Vendeur du Dépôt (Ventes et stock commercial dépôt uniquement)
                  </option>
                  <option value="depot_manager">
                    Manager du Dépôt (Tous sites + création transferts, sans gestion comptes)
                  </option>
                  <option value="super_admin">
                    Super Administrateur (Accès total)
                  </option>
                </select>
                <p className="text-[11px] text-slate-500 mt-1">
                  {ROLE_PERMISSIONS[newRole].description}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Emplacement d'affectation *
                  </label>
                  <select
                    value={newLocationId}
                    onChange={(e) => setNewLocationId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
                  >
                    {getAllowedLocationsForRole(newRole).map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        {loc.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Statut du compte *</label>
                  <select
                    value={newIsActive ? 'ACTIVE' : 'INACTIVE'}
                    onChange={(e) => setNewIsActive(e.target.value === 'ACTIVE')}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
                  >
                    <option value="ACTIVE">Actif (Connexion autorisée)</option>
                    <option value="INACTIVE">Désactivé (Connexion bloquée)</option>
                  </select>
                </div>
              </div>

              <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-[11px] text-blue-900">
                Un mot de passe provisoire sécurisé de 12 caractères sera généré automatiquement côté serveur. Il ne sera jamais enregistré en clair dans Firestore.
              </div>

              <div className="pt-3 flex justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold shadow-md cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Création serveur...' : 'Créer le Compte'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Edit User */}
      {editingUser && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 text-xs max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="font-bold text-slate-900 text-base">Modifier Collaborateur</h3>
                <p className="text-xs text-slate-500">
                  Matricule : <span className="font-mono font-bold text-blue-700">{editingUser.matricule}</span> • {editingUser.email}
                </p>
              </div>
              <button
                onClick={() => setEditingUser(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalError && (
              <div className="mt-3 p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{modalError}</span>
              </div>
            )}

            <form onSubmit={handleEditSubmit} className="space-y-3.5 pt-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Nom *</label>
                  <input
                    type="text"
                    required
                    value={editLastName}
                    onChange={(e) => setEditLastName(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs uppercase"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Prénom *</label>
                  <input
                    type="text"
                    required
                    value={editFirstName}
                    onChange={(e) => setEditFirstName(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Téléphone *</label>
                <input
                  type="tel"
                  required
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Rôle *</label>
                <select
                  value={editRole}
                  onChange={(e) => {
                    const r = e.target.value as UserRole;
                    setEditRole(r);
                    if (r === 'depot_manager' || r === 'depot_seller') {
                      setEditLocationId('depot_principal');
                    } else if (r === 'boutique_lead_seller' && editLocationId === 'depot_principal') {
                      setEditLocationId('boutique_1');
                    }
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
                >
                  <option value="boutique_lead_seller">Vendeur Principal Boutique</option>
                  <option value="depot_seller">Vendeur du Dépôt</option>
                  <option value="depot_manager">Manager du Dépôt</option>
                  <option value="super_admin">Super Administrateur</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Emplacement *</label>
                  <select
                    value={editLocationId}
                    onChange={(e) => setEditLocationId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
                  >
                    {getAllowedLocationsForRole(editRole).map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        {loc.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Statut *</label>
                  <select
                    value={editIsActive ? 'ACTIVE' : 'INACTIVE'}
                    onChange={(e) => setEditIsActive(e.target.value === 'ACTIVE')}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
                  >
                    <option value="ACTIVE">Actif</option>
                    <option value="INACTIVE">Désactivé</option>
                  </select>
                </div>
              </div>

              <div className="pt-3 flex justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold shadow-md cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Enregistrement...' : 'Confirmer les Modifications'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Created Password Display (Shown once) */}
      {createdCredentials && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 text-xs text-center">
            <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto mb-3">
              <CheckCircle2 className="w-6 h-6" />
            </div>

            <h3 className="font-black text-base text-slate-900">Compte Créé avec Succès</h3>
            <p className="text-slate-500 mt-1">
              Transmettez ce mot de passe provisoire au collaborateur. Il ne sera plus consultable après fermeture (non stocké dans Firestore).
            </p>

            <div className="my-4 p-4 bg-slate-50 rounded-xl border border-slate-200 text-left space-y-2">
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase">Matricule :</span>
                <p className="font-mono font-bold text-blue-700 text-sm">{createdCredentials.user.matricule}</p>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase">Email de Connexion :</span>
                <p className="font-mono font-bold text-slate-800">{createdCredentials.user.email}</p>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase">Mot de Passe Provisoire :</span>
                <p className="font-mono font-black text-red-600 text-base tracking-wider bg-white px-2.5 py-1.5 rounded border border-slate-200 mt-0.5">
                  {createdCredentials.password}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() =>
                  copyToClipboard(
                    `Matricule: ${createdCredentials.user.matricule}\nEmail: ${createdCredentials.user.email}\nMot de passe provisoire: ${createdCredentials.password}`
                  )
                }
                className="flex-1 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-4 h-4" />
                <span>{copied ? 'Copié !' : 'Copier les accès'}</span>
              </button>
              <button
                onClick={() => setCreatedCredentials(null)}
                className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold cursor-pointer"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Confirm Password Reset / Change */}
      {resetTarget && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  Réinitialiser / Modifier le Mot de Passe
                </h3>
                <p className="text-xs text-slate-500">
                  {resetTarget.displayName} (<span className="font-mono font-bold text-blue-700">{resetTarget.matricule}</span>)
                </p>
              </div>
              <button
                onClick={() => setResetTarget(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalError && (
              <div className="mt-3 p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{modalError}</span>
              </div>
            )}

            <form onSubmit={handleConfirmResetPassword} className="space-y-4 pt-4">
              <div className="space-y-2">
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
                  <input
                    type="radio"
                    name="resetMode"
                    checked={resetMode === 'AUTO'}
                    onChange={() => setResetMode('AUTO')}
                    className="mt-0.5"
                  />
                  <div>
                    <p className="font-bold text-slate-900">Générer un mot de passe provisoire sécurisé</p>
                    <p className="text-[11px] text-slate-500">12 caractères aléatoires générés côté serveur</p>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
                  <input
                    type="radio"
                    name="resetMode"
                    checked={resetMode === 'CUSTOM'}
                    onChange={() => setResetMode('CUSTOM')}
                    className="mt-0.5"
                  />
                  <div className="flex-1">
                    <p className="font-bold text-slate-900">Définir un nouveau mot de passe manuel</p>
                    <p className="text-[11px] text-slate-500">Réservé exclusivement au Super Administrateur</p>
                  </div>
                </label>
              </div>

              {resetMode === 'CUSTOM' && (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Nouveau mot de passe (min. 8 caractères) *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={8}
                    value={customPassword}
                    onChange={(e) => setCustomPassword(e.target.value)}
                    placeholder="Saisissez le nouveau mot de passe..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>
              )}

              <div className="pt-3 flex justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-bold shadow-md cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Application...' : 'Confirmer la Réinitialisation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Password Reset Result */}
      {resetResult && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 text-xs text-center">
            <KeyRound className="w-10 h-10 text-amber-500 mx-auto mb-2" />
            <h3 className="font-black text-base text-slate-900">Mot de Passe Mis à Jour</h3>
            <p className="text-slate-500 mt-1">
              Pour {resetResult.user.displayName} ({resetResult.user.matricule}) :
            </p>

            <div className="my-4 p-3 bg-amber-50 border border-amber-200 rounded-xl">
              <span className="text-[10px] text-amber-800 font-bold block mb-1">
                Nouveau mot de passe provisoire :
              </span>
              <p className="font-mono font-black text-red-600 text-base tracking-wider">
                {resetResult.newPassword}
              </p>
            </div>

            {resetResult.note && (
              <p className="text-[11px] text-slate-500 mb-3 text-left bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                {resetResult.note}
              </p>
            )}

            <button
              onClick={() => {
                copyToClipboard(resetResult.newPassword);
                setResetResult(null);
              }}
              className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold cursor-pointer"
            >
              Copier et Fermer
            </button>
          </div>
        </div>
      )}

      {/* Modal: Confirm Account Activation/Deactivation */}
      {statusTarget && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-2xl border border-slate-200 text-xs text-center">
            <div
              className={`w-12 h-12 rounded-full flex items-center justify-center mx-auto mb-3 ${
                statusTarget.isActive ? 'bg-red-100 text-red-600' : 'bg-emerald-100 text-emerald-600'
              }`}
            >
              {statusTarget.isActive ? <UserX className="w-6 h-6" /> : <UserCheck className="w-6 h-6" />}
            </div>

            <h3 className="font-black text-base text-slate-900">
              {statusTarget.isActive ? 'Désactiver ce compte ?' : 'Réactiver ce compte ?'}
            </h3>
            <p className="text-slate-600 mt-1.5 leading-relaxed">
              Collaborateur : <strong>{statusTarget.displayName}</strong> ({statusTarget.matricule}).{' '}
              {statusTarget.isActive
                ? "L'utilisateur ne pourra plus se connecter à GESTOCK PRO et ses jetons seront révoqués."
                : "L'utilisateur retrouvera l'accès selon son rôle et son affectation."}
            </p>

            <div className="mt-3 text-left">
              <label className="block font-bold text-slate-700 mb-1">
                Motif (journalisé dans l'audit)
              </label>
              <input
                type="text"
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
                placeholder={
                  statusTarget.isActive
                    ? 'Ex: Fin de contrat, suspension temporaire...'
                    : 'Ex: Reprise de poste...'
                }
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>

            <div className="mt-5 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setStatusTarget(null);
                  setStatusReason('');
                }}
                className="flex-1 py-2.5 border border-slate-300 rounded-xl font-bold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleConfirmToggleStatus}
                className={`flex-1 py-2.5 text-white rounded-xl font-bold cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  statusTarget.isActive
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {statusTarget.isActive ? 'Confirmer Désactivation' : 'Confirmer Réactivation'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
