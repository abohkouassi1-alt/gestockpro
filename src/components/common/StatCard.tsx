import React from 'react';
import { LucideIcon } from 'lucide-react';

interface StatCardProps {
  label: string;
  value: string | number;
  subValue?: string | React.ReactNode;
  icon: LucideIcon;
  variant?: 'blue' | 'red' | 'emerald' | 'amber' | 'slate';
  pulse?: boolean;
}

export const StatCard: React.FC<StatCardProps> = ({
  label,
  value,
  subValue,
  icon: Icon,
  variant = 'blue',
  pulse = false
}) => {
  const variantStyles = {
    blue: {
      iconBg: 'bg-blue-50 text-blue-600',
      valueColor: 'text-slate-900',
      border: 'border-slate-200'
    },
    red: {
      iconBg: 'bg-red-50 text-red-600',
      valueColor: 'text-red-600',
      border: 'border-red-200'
    },
    emerald: {
      iconBg: 'bg-emerald-50 text-emerald-600',
      valueColor: 'text-emerald-700',
      border: 'border-emerald-200'
    },
    amber: {
      iconBg: 'bg-amber-50 text-amber-600',
      valueColor: 'text-amber-800',
      border: 'border-amber-200'
    },
    slate: {
      iconBg: 'bg-slate-100 text-slate-700',
      valueColor: 'text-slate-900',
      border: 'border-slate-200'
    }
  };

  const current = variantStyles[variant];

  return (
    <div className={`bg-white rounded-2xl p-5 border ${current.border} shadow-2xs hover:shadow-md transition-all`}>
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">{label}</span>
        <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${current.iconBg} ${pulse ? 'animate-pulse' : ''}`}>
          <Icon className="w-5 h-5" />
        </div>
      </div>
      <div className="mt-3">
        <p className={`text-2xl font-black tracking-tight font-mono ${current.valueColor}`}>{value}</p>
        {subValue && (
          <div className="text-xs text-slate-500 mt-1 font-medium">{subValue}</div>
        )}
      </div>
    </div>
  );
};
