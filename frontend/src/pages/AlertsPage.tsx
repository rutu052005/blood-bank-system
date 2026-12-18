import React, { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../services/api.js';
import { Alert } from '../types/index.js';
import { useAuth } from '../context/AuthContext.js';
import {
  getAlertTargetRole,
  getRoleDisplayLabel,
  isAlertForCurrentUser,
  isWorkflowAlert,
} from '../utils/workflowNotifications.js';
import {
  Bell,
  CheckCircle2,
  AlertTriangle,
  Info,
  ShieldAlert,
  ArrowRight,
  Building2,
  UserCheck,
  Inbox,
  Globe,
} from 'lucide-react';

export const AlertsPage: React.FC = () => {
  const { user } = useAuth();
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [viewScope, setViewScope] = useState<'my-inbox' | 'all-network'>('my-inbox');

  const fetchAlerts = () => {
    api.getAlerts().then(res => setAlerts(Array.isArray(res) ? res : [])).catch(() => {});
  };

  useEffect(() => {
    fetchAlerts();
    const interval = setInterval(fetchAlerts, 20000);
    const onUpdate = () => fetchAlerts();
    window.addEventListener('bloodbank-workflow-updated', onUpdate);
    return () => {
      clearInterval(interval);
      window.removeEventListener('bloodbank-workflow-updated', onUpdate);
    };
  }, []);

  const handleAcknowledge = async (id: string) => {
    try {
      await api.acknowledgeAlert(id);
      fetchAlerts();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const myAlerts = useMemo(
    () => alerts.filter(a => isAlertForCurrentUser(a, user)),
    [alerts, user]
  );

  const displayedAlerts = viewScope === 'my-inbox' ? myAlerts : alerts;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-extrabold text-white tracking-tight flex items-center gap-2">
            <Bell className="w-6 h-6 text-emerald-400" /> System Alerts & Workflow Notifications
          </h1>
          <p className="text-xs text-zinc-400">
            Role-targeted notifications across Request Manager, Central System Admin, Hospital Admin & Inventory Manager.
          </p>
        </div>

        {/* Inbox Scope Switcher */}
        <div className="flex items-center bg-zinc-900 p-1 rounded-xl border border-zinc-800 gap-1 self-start sm:self-auto">
          <button
            onClick={() => setViewScope('my-inbox')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold font-mono transition cursor-pointer flex items-center gap-1.5 ${
              viewScope === 'my-inbox'
                ? 'bg-emerald-500 text-black font-black shadow-sm'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            <Inbox className="w-3.5 h-3.5" />
            <span>My Role Inbox ({myAlerts.length})</span>
          </button>
          <button
            onClick={() => setViewScope('all-network')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold font-mono transition cursor-pointer flex items-center gap-1.5 ${
              viewScope === 'all-network'
                ? 'bg-emerald-500 text-black font-black shadow-sm'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>All Network ({alerts.length})</span>
          </button>
        </div>
      </div>

      {/* Role Context Info Strip */}
      {user && (
        <div className="bg-zinc-900/70 border border-zinc-800 rounded-xl px-4 py-2.5 text-xs font-mono flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-zinc-300">
            <UserCheck className="w-4 h-4 text-emerald-400" />
            <span>
              Viewing notifications as <b className="text-white">{user.name}</b> ({getRoleDisplayLabel(user.role)})
            </span>
          </div>
          <span className="text-[11px] text-emerald-400 font-bold">
            Hospital Scope: {user.hospital_id} ({user.hospital_name || 'Assigned Node'})
          </span>
        </div>
      )}

      <div className="space-y-3">
        {displayedAlerts.length === 0 ? (
          <div className="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-8 text-center text-xs font-mono text-zinc-400">
            No notifications in your {viewScope === 'my-inbox' ? 'role inbox' : 'network feed'} yet. Issue a blood request on Requests & Dispatch to trigger the automated notification workflow.
          </div>
        ) : (
          displayedAlerts.map((alert) => {
            const targetRole = getAlertTargetRole(alert);
            const workflowMsg = isWorkflowAlert(alert);
            const isAvailableNotice = alert.type === 'WF_RESULT_AVAILABLE';
            const isUnavailableNotice = alert.type === 'WF_RESULT_UNAVAILABLE';

            let borderClass = 'border-slate-200 bg-white';
            let icon = <Info className="w-4 h-4 text-blue-500 shrink-0 mt-0.5" />;
            let sevBadge = 'bg-blue-100 text-blue-800';

            if (isAvailableNotice) {
              borderClass = 'border-emerald-300 bg-emerald-50/40';
              icon = <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />;
              sevBadge = 'bg-emerald-600 text-white font-black';
            } else if (isUnavailableNotice || alert.severity === 'CRITICAL') {
              borderClass = 'border-rose-300 bg-rose-50/40';
              icon = <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />;
              sevBadge = 'bg-rose-600 text-white font-black';
            } else if (alert.severity === 'WARNING') {
              borderClass = 'border-amber-200 bg-amber-50/30';
              icon = <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />;
              sevBadge = 'bg-amber-100 text-amber-900';
            }

            return (
              <div
                key={alert.id}
                className={`p-4 rounded-xl border ${borderClass} shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3`}
              >
                <div className="flex items-start gap-3">
                  {icon}
                  <div>
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className={`px-2 py-0.5 rounded text-[10px] uppercase font-bold ${sevBadge}`}>
                        {isAvailableNotice ? 'AVAILABLE' : isUnavailableNotice ? 'NOT AVAILABLE' : alert.severity}
                      </span>

                      {workflowMsg && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-slate-900 text-emerald-300">
                          To: {getRoleDisplayLabel(targetRole)}
                        </span>
                      )}

                      {alert.hospital_id && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-slate-100 text-slate-700 flex items-center gap-1">
                          <Building2 className="w-3 h-3" /> {alert.hospital_id}
                        </span>
                      )}

                      <h3 className="font-extrabold text-xs text-slate-900">{alert.title}</h3>
                    </div>
                    <p className="text-xs text-slate-600">{alert.message}</p>
                    <div className="text-[10px] text-slate-400 font-mono mt-1">
                      Created: {new Date(alert.created_at).toLocaleString()}
                      {alert.entity_id ? ` • Ref: ${alert.entity_id}` : ''}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {workflowMsg && alert.entity_id && alert.entity_id.startsWith('REQ') && (
                    <Link
                      to={`/requests/${alert.entity_id}`}
                      className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition flex items-center gap-1"
                    >
                      <span>Open Request</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  )}

                  {!alert.is_acknowledged ? (
                    <button
                      onClick={() => handleAcknowledge(alert.id)}
                      className="bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Acknowledge
                    </button>
                  ) : (
                    <span className="text-xs text-emerald-700 font-semibold flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Acknowledged
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
