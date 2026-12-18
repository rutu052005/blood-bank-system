import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  XCircle,
  Clock,
  Send,
  ShieldCheck,
  Building2,
  PackageSearch,
  BellRing,
  ArrowRight,
  Zap,
  RefreshCw,
  Truck,
  Lock,
} from 'lucide-react';
import { BloodRequest, Hospital, User, WorkflowHistoryEntry } from '../types/index.js';
import { getWorkflowHistory } from '../utils/workflowNotifications.js';

interface WorkflowPipelineTrackerProps {
  request: BloodRequest;
  user: User | null;
  hospitals?: Hospital[];
  onTriggerStep?: (
    action: 'ROUTE_TO_HOSPITAL_ADMIN' | 'FORWARD_TO_INVENTORY' | 'CHECK_INVENTORY' | 'RUN_ALL_REMAINING',
    options?: { target_hospital_id?: string; force_availability?: 'AVAILABLE' | 'NOT_AVAILABLE' }
  ) => Promise<void>;
  busy?: boolean;
}

export const WorkflowPipelineTracker: React.FC<WorkflowPipelineTrackerProps> = ({
  request,
  user,
  hospitals = [],
  onTriggerStep,
  busy = false,
}) => {
  const history = getWorkflowHistory(request);
  const [selectedHospitalId, setSelectedHospitalId] = useState<string>(
    hospitals.find(h => h.id !== request.requesting_hospital_id)?.id || 'H001'
  );

  // Extract latest entry per step 1..5
  const byStep = new Map<number, WorkflowHistoryEntry>();
  history.forEach(entry => {
    byStep.set(entry.step, entry);
  });

  const step1 = byStep.get(1);
  const step2 = byStep.get(2);
  const step3 = byStep.get(3);
  const step4 = byStep.get(4);
  const step5 = byStep.get(5);

  const isAvailableResult = step4?.availability_result === 'AVAILABLE' || step5?.availability_result === 'AVAILABLE';
  const isUnavailableResult = step4?.availability_result === 'NOT_AVAILABLE' || step5?.availability_result === 'NOT_AVAILABLE';

  const targetHospId = step2?.target_hospital_id || step3?.target_hospital_id || step4?.target_hospital_id;
  const targetHospName = step2?.target_hospital_name || step3?.target_hospital_name || step4?.target_hospital_name;

  const steps = [
    {
      num: 1,
      title: 'Request Manager',
      subtitle: 'Blood Units Requested',
      role: 'REQUEST_MANAGER',
      icon: Send,
      done: Boolean(step1) || Boolean(request.id),
      active: !step2,
      failed: false,
      detail: step1
        ? `${request.requesting_hospital_name || request.requesting_hospital_id} requested ${step1.requested_units || request.items?.[0]?.quantity || 2}u ${request.items?.[0]?.blood_group || ''} ${request.items?.[0]?.component || ''}`
        : `Request ${request.id} submitted`,
      time: step1?.timestamp || request.created_at,
    },
    {
      num: 2,
      title: 'Central System Admin',
      subtitle: 'Routed to Target Hospital',
      role: 'SYSTEM_ADMIN',
      icon: ShieldCheck,
      done: Boolean(step2),
      active: Boolean(step1 || request.id) && !step2,
      failed: false,
      detail: step2
        ? `Routed to ${step2.target_hospital_name || step2.target_hospital_id} Admin`
        : 'Pending Central Admin routing',
      time: step2?.timestamp,
    },
    {
      num: 3,
      title: 'Hospital Admin',
      subtitle: 'Notified & Forwarded',
      role: 'HOSPITAL_ADMIN',
      icon: Building2,
      done: Boolean(step3),
      active: Boolean(step2) && !step3,
      failed: false,
      detail: step3
        ? `Forwarded to ${step3.target_hospital_name || ''} Inventory Mgr`
        : targetHospName
        ? `Awaiting ${targetHospName} Admin`
        : 'Awaiting Hospital Admin',
      time: step3?.timestamp,
    },
    {
      num: 4,
      title: 'Inventory Manager',
      subtitle: 'Availability Check',
      role: 'INVENTORY_MANAGER',
      icon: PackageSearch,
      done: Boolean(step4),
      active: Boolean(step3) && !step4,
      failed: isUnavailableResult,
      detail: step4
        ? isAvailableResult
          ? `AVAILABLE (${step4.available_units_found ?? '?'}u found, Hold placed)`
          : `NOT AVAILABLE (${step4.available_units_found ?? 0}/${step4.requested_units ?? '?'}u)`
        : 'Pending live stock check',
      time: step4?.timestamp,
    },
    {
      num: 5,
      title: 'Request Manager',
      subtitle: 'Final Notification Sent',
      role: 'REQUEST_MANAGER',
      icon: BellRing,
      done: Boolean(step5),
      active: Boolean(step4) && !step5,
      failed: isUnavailableResult,
      detail: step5
        ? isAvailableResult
          ? `Confirmed Available • Transfer ${step5.transfer_id || 'Ready'}`
          : 'Notified: Blood Not Available'
        : 'Awaiting final confirmation',
      time: step5?.timestamp,
    },
  ];

  return (
    <div className="bg-[#090d16] text-white rounded-2xl p-5 border border-zinc-800 shadow-xl space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-zinc-800 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-emerald-400">
              END-TO-END AUTOMATED WORKFLOW PIPELINE
            </span>
          </div>
          <h3 className="text-sm font-black text-white mt-0.5 flex items-center gap-2">
            5-Stage Role Routing & Notification Lifecycle
          </h3>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {isAvailableResult && (
            <span className="px-3 py-1 rounded-full text-[11px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" /> BLOOD AVAILABLE & CONFIRMED
            </span>
          )}
          {isUnavailableResult && (
            <span className="px-3 py-1 rounded-full text-[11px] font-black bg-rose-500/20 text-rose-300 border border-rose-500/40 flex items-center gap-1.5">
              <XCircle className="w-3.5 h-3.5" /> NOT AVAILABLE AT TARGET HOSPITAL
            </span>
          )}
          {!step4 && (
            <span className="px-3 py-1 rounded-full text-[11px] font-black bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center gap-1.5 animate-pulse">
              <Clock className="w-3.5 h-3.5" /> PIPELINE IN PROGRESS
            </span>
          )}
        </div>
      </div>

      {/* 5-Step Animated Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
        {steps.map((s) => {
          const Icon = s.icon;
          let cardClass = 'bg-zinc-950/60 border-zinc-800 text-zinc-500';
          let iconWrap = 'bg-zinc-900 text-zinc-500 border-zinc-800';

          if (s.failed && s.done) {
            cardClass = 'bg-rose-950/25 border-rose-500/50 text-rose-200';
            iconWrap = 'bg-rose-500/20 text-rose-400 border-rose-500/40';
          } else if (s.done) {
            cardClass = 'bg-emerald-950/20 border-emerald-500/40 text-emerald-100';
            iconWrap = 'bg-emerald-500 text-black border-emerald-400';
          } else if (s.active) {
            cardClass = 'bg-amber-950/20 border-amber-500/50 text-amber-100 ring-1 ring-amber-500/30';
            iconWrap = 'bg-amber-500/20 text-amber-300 border-amber-400 animate-pulse';
          }

          return (
            <div key={s.num} className={`p-3.5 rounded-xl border transition-all duration-300 flex flex-col justify-between ${cardClass}`}>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] font-black opacity-80">STEP {s.num}</span>
                  <div className={`w-7 h-7 rounded-lg border flex items-center justify-center ${iconWrap}`}>
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                </div>
                <div>
                  <div className="font-extrabold text-xs text-white leading-tight">{s.title}</div>
                  <div className="text-[10px] font-mono text-zinc-400 mt-0.5">{s.subtitle}</div>
                </div>
                <p className="text-[11px] leading-snug text-zinc-300">{s.detail}</p>
              </div>

              {s.time && (
                <div className="text-[9px] font-mono text-zinc-500 mt-2 pt-2 border-t border-zinc-800/60">
                  {new Date(s.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Hold / Transfer Quick Summary if Available */}
      {isAvailableResult && step4 && (
        <div className="p-3.5 rounded-xl bg-emerald-950/20 border border-emerald-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-mono">
          <div className="flex flex-wrap items-center gap-3 text-emerald-300">
            {step4.hold_id && (
              <span className="flex items-center gap-1 bg-black/50 px-2.5 py-1 rounded-lg border border-emerald-500/30">
                <Lock className="w-3 h-3 text-amber-400" /> Hold: <b>{step4.hold_id}</b>
              </span>
            )}
            {step4.transfer_id && (
              <span className="flex items-center gap-1 bg-black/50 px-2.5 py-1 rounded-lg border border-emerald-500/30">
                <Truck className="w-3 h-3 text-cyan-400" /> Transfer: <b>{step4.transfer_id}</b>
              </span>
            )}
            {step4.inventory_id && (
              <span className="text-zinc-300">
                Source Batch: <b className="text-white">{step4.inventory_id}</b> ({targetHospName})
              </span>
            )}
          </div>

          <Link
            to="/transfers"
            className="px-3 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-black font-black rounded-lg text-xs inline-flex items-center gap-1 shrink-0 transition"
          >
            <span>Go to Transfers to Confirm Receipt</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      )}

      {/* Role Action Controls (for Admin / Hospital Admin / Inventory Manager stepping & verification) */}
      {onTriggerStep && user?.role !== 'REQUEST_MANAGER' && (
        <div className="p-4 rounded-xl bg-black/60 border border-zinc-800 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="text-xs font-mono font-bold text-zinc-300 flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-emerald-400" />
              <span>Workflow Role Actions & Automated Trigger</span>
            </div>
            <span className="text-[10px] font-mono text-zinc-500">
              Logged in as: <b className="text-emerald-400">{user?.role}</b> ({user?.hospital_id})
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Step 2 / Re-route: Central System Admin */}
            {(user?.role === 'SYSTEM_ADMIN' || !step2) && (
              <div className="flex items-center gap-2 flex-wrap">
                {hospitals.length > 0 && (
                  <select
                    value={selectedHospitalId}
                    onChange={e => setSelectedHospitalId(e.target.value)}
                    className="bg-zinc-900 border border-zinc-700 text-zinc-200 text-xs rounded-lg px-2.5 py-1.5 font-mono"
                  >
                    {hospitals
                      .filter(h => h.id !== request.requesting_hospital_id)
                      .map(h => (
                        <option key={h.id} value={h.id}>
                          {h.id} - {h.name} ({h.city})
                        </option>
                      ))}
                  </select>
                )}

                {user?.role === 'SYSTEM_ADMIN' && (
                  <button
                    disabled={busy}
                    onClick={() => onTriggerStep('ROUTE_TO_HOSPITAL_ADMIN', { target_hospital_id: selectedHospitalId })}
                    className="px-3 py-1.5 bg-purple-600 hover:bg-purple-500 text-white font-bold rounded-lg text-xs transition disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>{step2 ? 'Re-Route to Hospital Admin' : 'Step 2: Send to Hospital Admin'}</span>
                  </button>
                )}
              </div>
            )}

            {/* Step 3: Hospital Admin forwards to Inventory Manager */}
            {user?.role === 'HOSPITAL_ADMIN' && step2 && !step3 && (
              <button
                disabled={busy}
                onClick={() => onTriggerStep('FORWARD_TO_INVENTORY', { target_hospital_id: targetHospId })}
                className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-black font-black rounded-lg text-xs transition disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
              >
                <Building2 className="w-3.5 h-3.5" />
                <span>Step 3: Forward Check to Inventory Manager</span>
              </button>
            )}

            {/* Step 4 & 5: Inventory Manager verifies stock & notifies Request Manager */}
            {(user?.role === 'INVENTORY_MANAGER' || user?.role === 'SYSTEM_ADMIN') && step3 && !step4 && (
              <>
                <button
                  disabled={busy}
                  onClick={() => onTriggerStep('CHECK_INVENTORY', { target_hospital_id: targetHospId })}
                  className="px-3 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-black font-black rounded-lg text-xs transition disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                >
                  <PackageSearch className="w-3.5 h-3.5" />
                  <span>Step 4: Auto-Check Stock & Notify Request Manager</span>
                </button>
                <button
                  disabled={busy}
                  onClick={() => onTriggerStep('CHECK_INVENTORY', { target_hospital_id: targetHospId, force_availability: 'NOT_AVAILABLE' })}
                  className="px-3 py-1.5 bg-rose-600 hover:bg-rose-500 text-white font-bold rounded-lg text-xs transition disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Mark Not Available & Notify</span>
                </button>
              </>
            )}

            {/* One-Click Complete Automation Button if stuck at earlier step */}
            {!step5 && (
              <button
                disabled={busy}
                onClick={() => onTriggerStep('RUN_ALL_REMAINING', { target_hospital_id: targetHospId || selectedHospitalId })}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-black font-black rounded-lg text-xs transition disabled:opacity-50 cursor-pointer flex items-center gap-1.5 ml-auto"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                <span>{busy ? 'Running Automation...' : 'Run Full Automated Flow Now'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Detailed Audit Trace of Workflow Steps */}
      {history.length > 0 && (
        <div className="space-y-1.5 pt-2 border-t border-zinc-800/80">
          <div className="text-[10px] font-mono font-bold uppercase text-zinc-500">
            Automated Notification & Audit Log ({history.length} events)
          </div>
          <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
            {history.map((entry, idx) => (
              <div key={idx} className="text-[11px] font-mono bg-black/50 border border-zinc-800/80 px-3 py-2 rounded-lg flex items-start justify-between gap-3">
                <div className="text-zinc-300">
                  <span className="text-emerald-400 font-bold mr-1.5">[Step {entry.step}]</span>
                  <span>{entry.message}</span>
                </div>
                <span className="text-[10px] text-zinc-500 shrink-0">
                  {new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
