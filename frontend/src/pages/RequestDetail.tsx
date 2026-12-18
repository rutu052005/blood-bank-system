import React, { useState, useEffect } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { api } from '../services/api.js';
import { BloodRequest, Hospital, MatchExplanation } from '../types/index.js';
import { PriorityBadge } from '../components/PriorityBadge.js';
import { TimelineVisualizer } from '../components/TimelineVisualizer.js';
import { WorkflowPipelineTracker } from '../components/WorkflowPipelineTracker.js';
import { MatchDisclaimer } from '../components/MatchDisclaimer.js';
import { useAuth } from '../context/AuthContext.js';
import { ArrowLeft, CheckCircle, XCircle, RotateCcw, Truck, ShieldAlert, Lock, CheckCircle2 } from 'lucide-react';

export const RequestDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { hasRole, user } = useAuth();
  const [request, setRequest] = useState<BloodRequest | null>(null);
  const [hospitals, setHospitals] = useState<Hospital[]>([]);
  const [matches, setMatches] = useState<MatchExplanation[]>([]);
  const [actionNotes, setActionNotes] = useState('');
  const [showConfirmModal, setShowConfirmModal] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [holdingId, setHoldingId] = useState<string | null>(null);
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const fetchRequestDetail = () => {
    if (id) {
      setLoading(true);
      api.getRequestById(id)
        .then(res => {
          if (res) {
            const parsedItems = Array.isArray(res.items) && res.items.length > 0
              ? res.items
              : [{ id: 'ITEM_DEFAULT', request_id: id, blood_group: 'O+', component: 'RBC', quantity: 2 }];
            
            setRequest({
              ...res,
              items: parsedItems,
            });

            if (res.matches && res.matches.length > 0) {
              setMatches(res.matches);
            } else {
              api.getRequestMatches(id)
                .then(m => {
                  if (m && m.length > 0) setMatches(m);
                })
                .catch(() => {});
            }
          }
        })
        .catch(err => {
          console.warn('[RequestDetail Fetch Error]', err);
        })
        .finally(() => setLoading(false));
    }
  };

  useEffect(() => {
    fetchRequestDetail();
    api.getHospitals().then(h => { if (Array.isArray(h)) setHospitals(h); }).catch(() => {});
    const onWorkflowUpdate = () => fetchRequestDetail();
    window.addEventListener('bloodbank-workflow-updated', onWorkflowUpdate);
    return () => window.removeEventListener('bloodbank-workflow-updated', onWorkflowUpdate);
  }, [id]);

  const handleWorkflowStep = async (
    action: 'ROUTE_TO_HOSPITAL_ADMIN' | 'FORWARD_TO_INVENTORY' | 'CHECK_INVENTORY' | 'RUN_ALL_REMAINING',
    options?: { target_hospital_id?: string; force_availability?: 'AVAILABLE' | 'NOT_AVAILABLE' }
  ) => {
    if (!id) return;
    try {
      setWorkflowBusy(true);
      await api.advanceRequestWorkflow(id, { action, ...options });
      setToastMessage('Workflow updated and real-time notification sent across Supabase.');
      setTimeout(() => setToastMessage(null), 5000);
      fetchRequestDetail();
    } catch (err: any) {
      alert(err.message || 'Workflow step failed');
    } finally {
      setWorkflowBusy(false);
    }
  };

  const handleUpdateStatus = async (targetStatus: string) => {
    if (!id) return;
    try {
      await api.updateRequestStatus(id, targetStatus, actionNotes);
      setShowConfirmModal(null);
      setActionNotes('');
      fetchRequestDetail();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handlePlaceHold = async (match: MatchExplanation) => {
    if (!id) return;
    try {
      setHoldingId(match.inventory_id);
      const res = await api.createHold({
        request_id: id,
        inventory_id: match.inventory_id,
        quantity: match.allocated_quantity || 1,
        ttl_minutes: 30,
      });
      setToastMessage(res.message || `2PL Reservation hold placed on Unit ${match.inventory_id}.`);
      setTimeout(() => setToastMessage(null), 5000);
      fetchRequestDetail();
    } catch (err: any) {
      alert(err.message || 'Failed to place hold');
    } finally {
      setHoldingId(null);
    }
  };

  const handleCreateTransfer = async (match: MatchExplanation) => {
    if (!id) return;
    try {
      // First approve if not approved
      if (request?.status !== 'APPROVED') {
        await api.updateRequestStatus(id, 'APPROVED', 'Authorized clinical approval for transfer dispatch');
      }
      await api.createTransfer({
        request_id: id,
        inventory_id: match.inventory_id,
        quantity: match.allocated_quantity,
      });
      navigate('/transfers');
    } catch (err: any) {
      alert(err.message);
    }
  };

  if (loading || !request) {
    return (
      <div className="p-12 text-center text-slate-400 font-mono text-xs flex flex-col items-center justify-center gap-3">
        <div className="w-8 h-8 border-2 border-emerald-500/20 border-t-emerald-400 rounded-full animate-spin" />
        <span>Loading blood request #{id} details from database...</span>
      </div>
    );
  }

  const primaryItem = (request.items && request.items.length > 0) 
    ? request.items[0] 
    : { blood_group: 'O+', component: 'RBC', quantity: 2 };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link to="/requests" className="p-2 bg-white rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 transition">
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-extrabold text-white font-mono">Request {request.id}</h1>
              <PriorityBadge priority={request.priority} />
            </div>
            <p className="text-xs text-zinc-400">
              Requesting Hospital: <span className="font-bold text-zinc-200">{request.requesting_hospital_name || 'Hospital Node'}</span>
            </p>
          </div>
        </div>

        {/* Action Buttons for Authorized Review */}
        {hasRole('SYSTEM_ADMIN', 'HOSPITAL_ADMIN', 'REQUEST_MANAGER') && request.status !== 'FULFILLED' && (
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowConfirmModal('APPROVED')}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold px-3 py-1.5 rounded-lg text-xs flex items-center gap-1 shadow-sm transition"
            >
              <CheckCircle className="w-3.5 h-3.5" /> Approve Request
            </button>
            <button
              onClick={() => setShowConfirmModal('RETURNED_FOR_REVIEW')}
              className="bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold px-3 py-1.5 rounded-lg text-xs flex items-center gap-1 shadow-sm transition"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Return for Review
            </button>
            <button
              onClick={() => setShowConfirmModal('REJECTED')}
              className="bg-rose-600 hover:bg-rose-700 text-white font-bold px-3 py-1.5 rounded-lg text-xs flex items-center gap-1 shadow-sm transition"
            >
              <XCircle className="w-3.5 h-3.5" /> Reject
            </button>
          </div>
        )}
      </div>

      {toastMessage && (
        <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 px-4 py-3 rounded-xl text-xs flex items-center gap-2 font-mono">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* 5-Step Role-Based Automated Workflow Pipeline */}
      <WorkflowPipelineTracker
        request={request}
        user={user}
        hospitals={hospitals}
        onTriggerStep={handleWorkflowStep}
        busy={workflowBusy}
      />

      {/* State Machine Timeline */}
      <TimelineVisualizer requestStatus={request.status} />

      {/* Request Item Overview */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <span className="text-[10px] font-bold text-slate-400 uppercase block">Required Resource</span>
          <span className="font-black text-slate-900 text-sm">{primaryItem.blood_group} {primaryItem.component}</span>
        </div>
        <div>
          <span className="text-[10px] font-bold text-slate-400 uppercase block">Quantity Needed</span>
          <span className="font-mono font-bold text-slate-900 text-sm">{primaryItem.quantity} units</span>
        </div>
        <div>
          <span className="text-[10px] font-bold text-slate-400 uppercase block">Effective Queue Score</span>
          <span className="font-mono font-black text-crimson-600 text-sm">{request.effective_score ?? 50} pts</span>
        </div>
      </div>

      {/* Matches Section */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
        <h2 className="text-base font-extrabold text-slate-900">Ranked Matching Engine Results (Engine 4 Dijkstra + Engine 3 FEFO)</h2>

        <MatchDisclaimer />

        {matches.length === 0 ? (
          <p className="text-xs text-slate-400 italic py-2">No compatible donor units found in available hospital network inventory.</p>
        ) : (
          matches.map((match, idx) => (
            <div key={match.inventory_id} className="border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2">
                <div>
                  <span className="font-extrabold text-sm text-slate-900">#{idx + 1} {match.hospital_name}</span>
                  <span className="text-xs text-slate-500 font-mono ml-2">(Unit: {match.inventory_id})</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-xs bg-slate-100 px-2 py-0.5 rounded text-slate-800">
                    Score: {match.total_score} / 100
                  </span>
                  {hasRole('SYSTEM_ADMIN', 'HOSPITAL_ADMIN', 'INVENTORY_MANAGER', 'REQUEST_MANAGER') && (
                    <div className="flex items-center gap-1.5">
                      <button
                        disabled={holdingId === match.inventory_id}
                        onClick={() => handlePlaceHold(match)}
                        className="bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-slate-950 font-extrabold px-3 py-1 rounded-lg text-xs flex items-center gap-1 shadow-sm transition"
                      >
                        {holdingId === match.inventory_id ? (
                          <>
                            <div className="w-3 h-3 border-2 border-slate-900 border-t-transparent rounded-full animate-spin" />
                            Locking...
                          </>
                        ) : (
                          <>
                            <Lock className="w-3.5 h-3.5" /> Place Hold (2PL)
                          </>
                        )}
                      </button>
                      <button
                        onClick={() => handleCreateTransfer(match)}
                        className="bg-crimson-600 hover:bg-crimson-700 text-white px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-1 shadow-sm transition"
                      >
                        <Truck className="w-3.5 h-3.5" /> Initiate Transfer
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Match Factors */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono">
                <div className="bg-slate-50 p-2 rounded text-slate-700">FEFO Expiry: {match.expiry_score} pts ({match.days_to_expiry}d left)</div>
                <div className="bg-slate-50 p-2 rounded text-slate-700">Dijkstra Dist: {match.distance_score} pts ({match.distance_km} km)</div>
                <div className="bg-slate-50 p-2 rounded text-slate-700">Qty Fit: {match.fit_score} pts ({match.allocated_quantity} units)</div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Confirmation Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-200 shadow-2xl space-y-4">
            <h2 className="text-base font-extrabold text-slate-900">
              Confirm Decision: {showConfirmModal}
            </h2>
            <p className="text-xs text-slate-600">
              Human decision required. Please enter notes or authorization details:
            </p>
            <textarea
              rows={3}
              value={actionNotes}
              onChange={(e) => setActionNotes(e.target.value)}
              placeholder="Authorization notes..."
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowConfirmModal(null)}
                className="px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-lg transition"
              >
                Cancel
              </button>
              <button
                onClick={() => handleUpdateStatus(showConfirmModal)}
                className="px-4 py-1.5 text-xs font-extrabold bg-crimson-600 text-white hover:bg-crimson-700 rounded-lg shadow-md transition"
              >
                Confirm {showConfirmModal}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
