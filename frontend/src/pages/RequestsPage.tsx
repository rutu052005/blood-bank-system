import React, { useState, useEffect } from 'react';
import { api } from '../services/api.js';
import { BloodRequest } from '../types/index.js';
import { useAuth } from '../context/AuthContext.js';
import { PriorityBadge } from '../components/PriorityBadge.js';
import { Link } from 'react-router-dom';
import { FileSpreadsheet, Plus, ChevronRight, Zap, CheckCircle2, XCircle, Clock } from 'lucide-react';
import {
  getWorkflowAutoPilot,
  setWorkflowAutoPilot,
  getLatestWorkflowStage,
  getWorkflowStageMeta,
  getWorkflowHistory,
} from '../utils/workflowNotifications.js';

export const RequestsPage: React.FC = () => {
  const { hasRole, user } = useAuth();
  const [requests, setRequests] = useState<BloodRequest[]>([]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [autoPilot, setAutoPilotState] = useState<boolean>(getWorkflowAutoPilot());
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [workflowBanner, setWorkflowBanner] = useState<{
    reqId: string;
    available?: boolean;
    text: string;
  } | null>(null);

  const [newReq, setNewReq] = useState({
    requesting_hospital_id: user?.hospital_id || 'H002',
    priority: 'URGENT' as const,
    blood_group: 'O+' as const,
    component: 'RBC' as const,
    quantity: 4,
  });

  const fetchRequests = () => {
    api.getRequests().then(res => setRequests(res)).catch(() => {});
  };

  useEffect(() => {
    fetchRequests();
    const interval = setInterval(fetchRequests, 20000);
    const onUpdate = () => fetchRequests();
    window.addEventListener('bloodbank-workflow-updated', onUpdate);
    return () => {
      clearInterval(interval);
      window.removeEventListener('bloodbank-workflow-updated', onUpdate);
    };
  }, []);

  const toggleAutoPilot = () => {
    const next = !autoPilot;
    setAutoPilotState(next);
    setWorkflowAutoPilot(next);
  };

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const created = await api.createRequest({
        requesting_hospital_id: newReq.requesting_hospital_id,
        priority: newReq.priority,
        auto_pilot: autoPilot,
        items: [{ blood_group: newReq.blood_group, component: newReq.component, quantity: newReq.quantity }],
      });
      setShowCreateModal(false);
      fetchRequests();

      const hist = getWorkflowHistory(created);
      const lastEntry = hist[hist.length - 1];
      if (autoPilot && lastEntry) {
        const avail = lastEntry.availability_result === 'AVAILABLE';
        setWorkflowBanner({
          reqId: created.id,
          available: avail,
          text: lastEntry.message,
        });
      } else {
        setWorkflowBanner({
          reqId: created.id,
          text: `Request ${created.id} submitted and routed to Central System Admin.`,
        });
      }
      setTimeout(() => setWorkflowBanner(null), 9000);
    } catch (err: any) {
      alert(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-extrabold text-white tracking-tight flex items-center gap-2">
            <FileSpreadsheet className="w-6 h-6 text-emerald-400" /> Patient Blood Requests & Dispatch
          </h1>
          <p className="text-xs text-zinc-400">
            Emergency triage queues (Emergency, Urgent, Routine) with fair waitlist management.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={toggleAutoPilot}
            className={`px-3 py-2 rounded-xl text-xs font-mono font-bold border transition flex items-center gap-1.5 cursor-pointer ${
              autoPilot
                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                : 'bg-zinc-900 border-zinc-700 text-zinc-300 hover:bg-zinc-800'
            }`}
            title="Toggle between fully automated 5-step execution and manual role-by-role stepping"
          >
            <Zap className={`w-3.5 h-3.5 ${autoPilot ? 'text-emerald-400 fill-emerald-400' : 'text-zinc-400'}`} />
            <span>{autoPilot ? 'Auto-Pilot: ON (Full Automated)' : 'Auto-Pilot: OFF (Manual Steps)'}</span>
          </button>

          {hasRole('SYSTEM_ADMIN', 'REQUEST_MANAGER', 'HOSPITAL_ADMIN') && (
            <button
              onClick={() => setShowCreateModal(true)}
              className="bg-crimson-600 hover:bg-crimson-700 text-white px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 shadow-md transition cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Issue Blood Request
            </button>
          )}
        </div>
      </div>

      {workflowBanner && (
        <div
          className={`p-4 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            workflowBanner.available === true
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
              : workflowBanner.available === false
              ? 'bg-rose-500/15 border-rose-500/40 text-rose-200'
              : 'bg-amber-500/15 border-amber-500/40 text-amber-200'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {workflowBanner.available === true ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            ) : workflowBanner.available === false ? (
              <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            ) : (
              <Clock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            )}
            <div>
              <div className="font-black uppercase tracking-wide text-[11px]">
                {workflowBanner.available === true
                  ? 'Automated Pipeline Complete: BLOOD AVAILABLE'
                  : workflowBanner.available === false
                  ? 'Automated Pipeline Complete: BLOOD NOT AVAILABLE'
                  : 'Request Registered'}
              </div>
              <p className="mt-0.5 font-mono text-[11px] opacity-90">{workflowBanner.text}</p>
            </div>
          </div>
          <Link
            to={`/requests/${workflowBanner.reqId}`}
            className="px-3 py-1.5 bg-white text-slate-900 font-extrabold rounded-lg text-xs shrink-0 hover:bg-slate-100 transition"
          >
            Inspect 5-Step Pipeline &rarr;
          </Link>
        </div>
      )}

      {/* Requests Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
              <tr>
                <th className="p-3">Req ID</th>
                <th className="p-3">Hospital</th>
                <th className="p-3">Priority</th>
                <th className="p-3">Need</th>
                <th className="p-3">Effective Score</th>
                <th className="p-3">Workflow Stage</th>
                <th className="p-3">Status</th>
                <th className="p-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {requests.map((req) => {
                const stageMeta = getWorkflowStageMeta(getLatestWorkflowStage(req));
                return (
                <tr key={req.id} className="hover:bg-slate-50 transition">
                  <td className="p-3 font-mono font-bold text-slate-900">{req.id}</td>
                  <td className="p-3 font-medium text-slate-700">{req.requesting_hospital_name}</td>
                  <td className="p-3">
                    <PriorityBadge priority={req.priority} />
                  </td>
                  <td className="p-3 font-bold text-slate-900">
                    {req.items[0]?.blood_group} {req.items[0]?.component} (Qty: {req.items[0]?.quantity})
                  </td>
                  <td className="p-3 font-mono font-bold text-crimson-600">{req.effective_score}</td>
                  <td className="p-3">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border bg-slate-900 ${stageMeta.colorClass}`}>
                      {stageMeta.label}
                    </span>
                  </td>
                  <td className="p-3">
                    <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-100 text-slate-800">
                      {req.status}
                    </span>
                  </td>
                  <td className="p-3">
                    <Link to={`/requests/${req.id}`} className="text-crimson-600 font-bold hover:underline flex items-center gap-0.5">
                      Review <ChevronRight className="w-3.5 h-3.5" />
                    </Link>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-2xl space-y-4">
            <h2 className="text-base font-extrabold text-slate-900">Issue New Blood Request</h2>
            <form onSubmit={handleCreateRequest} className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-slate-700">Requesting Hospital</label>
                <select
                  value={newReq.requesting_hospital_id}
                  onChange={(e) => setNewReq({ ...newReq, requesting_hospital_id: e.target.value })}
                  className="w-full mt-1 p-2 bg-slate-50 border border-slate-300 rounded-lg font-bold"
                >
                  <option value="H001">H001 KLE Hospital</option>
                  <option value="H002">H002 District Hospital</option>
                  <option value="H003">H003 City Care Hospital</option>
                  <option value="H004">H004 Sahyadri Medical Center</option>
                  <option value="H005">H005 Shree Hospital</option>
                </select>
              </div>

              <div>
                <label className="font-bold text-slate-700">Priority Level</label>
                <select
                  value={newReq.priority}
                  onChange={(e) => setNewReq({ ...newReq, priority: e.target.value as any })}
                  className="w-full mt-1 p-2 bg-slate-50 border border-slate-300 rounded-lg font-bold"
                >
                  <option value="EMERGENCY">EMERGENCY (Level 0 Queue)</option>
                  <option value="URGENT">URGENT (Level 1 Queue)</option>
                  <option value="ROUTINE">ROUTINE (Level 2 Queue)</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-slate-700">Blood Group</label>
                  <select
                    value={newReq.blood_group}
                    onChange={(e) => setNewReq({ ...newReq, blood_group: e.target.value as any })}
                    className="w-full mt-1 p-2 bg-slate-50 border border-slate-300 rounded-lg font-bold"
                  >
                    {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map(g => (
                      <option key={g} value={g}>{g}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-bold text-slate-700">Component</label>
                  <select
                    value={newReq.component}
                    onChange={(e) => setNewReq({ ...newReq, component: e.target.value as any })}
                    className="w-full mt-1 p-2 bg-slate-50 border border-slate-300 rounded-lg font-bold"
                  >
                    {['RBC', 'PLATELETS', 'PLASMA', 'WHOLE_BLOOD'].map(c => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="font-bold text-slate-700">Quantity Needed (Units)</label>
                <input
                  type="number"
                  min="1"
                  value={newReq.quantity}
                  onChange={(e) => setNewReq({ ...newReq, quantity: parseInt(e.target.value, 10) })}
                  className="w-full mt-1 p-2 bg-slate-50 border border-slate-300 rounded-lg font-bold"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-1.5 text-xs font-extrabold bg-crimson-600 text-white hover:bg-crimson-700 rounded-lg shadow-md disabled:opacity-50"
                >
                  {submitting ? 'Submitting & Routing...' : autoPilot ? 'Submit & Auto-Run Pipeline' : 'Submit Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
