import React from 'react';
import { AuditLogsView } from '../components/AuditLogsView';
import {
  AppNotificationModel,
  AuditLogModel,
  LocationModel,
  PageId,
} from '../types';

interface HistoriquePageProps {
  logs: AuditLogModel[];
  notifications: AppNotificationModel[];
  locations: LocationModel[];
  onNavigate?: (page: PageId) => void;
  initialTab?: 'audit' | 'notifications';
}

export const HistoriquePage: React.FC<HistoriquePageProps> = ({
  logs,
  notifications,
  locations,
  onNavigate,
  initialTab = 'audit',
}) => {
  return (
    <AuditLogsView
      logs={logs}
      notifications={notifications}
      locations={locations}
      onNavigate={onNavigate}
      initialTab={initialTab}
    />
  );
};
