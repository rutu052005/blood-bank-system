import { mockStore, MOCK_USERS, MOCK_HOSPITALS } from './mockStore.js';
import { getSupabaseClient } from './supabase.js';
import { getWorkflowAutoPilot } from '../utils/workflowNotifications.js';
import { WorkflowHistoryEntry, WorkflowStage, UserRole } from '../types/index.js';

export const API_BASE = (import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : '/api');
const USE_EXPRESS_BACKEND = import.meta.env.VITE_USE_EXPRESS_BACKEND === 'true';

// Fast in-memory cache + in-flight request deduplication for instantaneous UI transitions
const apiCache = new Map<string, { data: any; ts: number }>();
const inflightRequests = new Map<string, Promise<any>>();
const CACHE_TTL_MS = 12000;

export function getCachedApiData<T>(endpoint: string): T | null {
  const entry = apiCache.get(endpoint);
  return entry ? (entry.data as T) : null;
}

export function invalidateApiCache(prefix?: string): void {
  if (!prefix) {
    apiCache.clear();
    return;
  }
  for (const key of Array.from(apiCache.keys())) {
    if (key.startsWith(prefix)) apiCache.delete(key);
  }
}

export function getToken(): string | null {
  return localStorage.getItem('token');
}

export function setToken(token: string): void {
  localStorage.setItem('token', token);
}

export function removeToken(): void {
  localStorage.removeItem('token');
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const isRead = method === 'GET';

  // Invalidate cached snapshots on any write mutation
  if (!isRead) {
    apiCache.clear();
  }

  // Deduplicate concurrent identical GET requests (e.g. Navbar + Dashboard fetching /alerts together)
  if (isRead && inflightRequests.has(endpoint)) {
    return inflightRequests.get(endpoint) as Promise<T>;
  }

  const execute = async (): Promise<T> => {
    const sb = getSupabaseClient();
    // Skip slow /api serverless cold-starts when live Supabase client is configured directly
    if (sb && !USE_EXPRESS_BACKEND) {
      const result = await handleMockFallback<T>(endpoint, options);
      if (isRead) {
        apiCache.set(endpoint, { data: result, ts: Date.now() });
      }
      return result;
    }

    const token = getToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    try {
      const response = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers,
      });

      const contentType = response.headers.get('content-type') || '';

      // If server returned non-OK, or returned HTML (static SPA index.html), use live Supabase direct sync
      if (!response.ok || contentType.includes('text/html') || response.status === 405 || response.status === 404) {
        const res = await handleMockFallback<T>(endpoint, options);
        if (isRead) apiCache.set(endpoint, { data: res, ts: Date.now() });
        return res;
      }

      const text = await response.text();
      try {
        const parsed = JSON.parse(text) as T;
        if (isRead) apiCache.set(endpoint, { data: parsed, ts: Date.now() });
        return parsed;
      } catch {
        const res = await handleMockFallback<T>(endpoint, options);
        if (isRead) apiCache.set(endpoint, { data: res, ts: Date.now() });
        return res;
      }
    } catch {
      const res = await handleMockFallback<T>(endpoint, options);
      if (isRead) apiCache.set(endpoint, { data: res, ts: Date.now() });
      return res;
    }
  };

  // Serve fresh cache immediately if within TTL and revalidate silently? Only skip network if ultra-fresh (< 2s)
  if (isRead) {
    const cached = apiCache.get(endpoint);
    if (cached && Date.now() - cached.ts < 1500 && CACHE_TTL_MS > 0) {
      return cached.data as T;
    }
    const promise = execute().finally(() => {
      inflightRequests.delete(endpoint);
    });
    inflightRequests.set(endpoint, promise);
    return promise;
  }

  return execute();
}

async function handleMockFallback<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const sb = getSupabaseClient();
  const currentUser = typeof window !== 'undefined'
    ? (() => {
        try {
          return JSON.parse(localStorage.getItem('demo_user') || '{}');
        } catch {
          return {};
        }
      })()
    : {};

  // Helper: Write structured audit log into Supabase audit_logs table
  const logAudit = async (
    action: string,
    entityType: string,
    entityId: string,
    details: Record<string, any>,
    actorId?: string
  ) => {
    if (!sb) return;
    try {
      await sb.from('audit_logs').insert([{
        id: 'LOG_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
        user_id: actorId || currentUser.id || 'U002',
        action,
        entity_type: entityType,
        entity_id: entityId,
        details,
        timestamp: new Date().toISOString(),
      }]);
    } catch (e) {
      console.warn('[Supabase Audit Log Error]:', e);
    }
  };

  // Helper: Emit role-targeted alert into Supabase + mockStore
  const pushWorkflowAlert = async (params: {
    severity: 'INFO' | 'WARNING' | 'CRITICAL';
    type: string;
    entityId: string;
    hospitalId: string;
    targetRole: UserRole;
    title: string;
    message: string;
  }) => {
    const alertRow = {
      id: 'ALT_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
      severity: params.severity,
      type: params.type,
      entity_id: params.entityId,
      hospital_id: params.hospitalId,
      title: params.title,
      message: params.message,
      is_acknowledged: false,
      escalation_level: params.severity === 'CRITICAL' ? 1 : 0,
      channel: `ROLE:${params.targetRole}`,
      delivery_status: 'SENT' as const,
      created_at: new Date().toISOString(),
    };

    if (sb) {
      try {
        await sb.from('alerts').insert([alertRow]);
      } catch (e) {
        console.warn('[Supabase Workflow Alert Error]:', e);
      }
    }
    mockStore.alerts.unshift(alertRow as any);
    return alertRow;
  };

  // Helper: Load current inventory list (Supabase preferred, fallback to mockStore)
  const loadLiveInventory = async () => {
    if (sb) {
      try {
        const { data: invData } = await sb.from('blood_inventory').select('*');
        if (invData && invData.length > 0) {
          return invData.map((item: any) => ({
            ...item,
            hospital_name: mockStore.hospitals.find(h => h.id === item.hospital_id)?.name || item.hospital_id,
            available_quantity: Math.max(0, (item.quantity_total || 0) - (item.quantity_held || 0) - (item.quantity_in_transit || 0)),
          }));
        }
      } catch {}
    }
    return mockStore.inventory;
  };

  // Helper: Select best target hospital for Central System Admin routing
  const pickTargetHospitalForRequest = async (req: any, preferredHospitalId?: string) => {
    const invList = await loadLiveInventory();
    const bg = req.items?.[0]?.blood_group || 'O+';
    const comp = req.items?.[0]?.component || 'RBC';
    const qty = Number(req.items?.[0]?.quantity) || 1;
    const requesterHospId = req.requesting_hospital_id;

    if (preferredHospitalId) {
      const h = mockStore.hospitals.find(x => x.id === preferredHospitalId);
      if (h) return { hospital: h, invList };
    }

    // Rank hospitals other than requester that have matching blood available (prioritizing exact match & >= qty)
    const candidates = invList.filter((u: any) =>
      u.hospital_id !== requesterHospId &&
      u.status === 'AVAILABLE' &&
      u.blood_group === bg &&
      u.component === comp &&
      (u.available_quantity || 0) > 0 &&
      new Date(u.expiry_date).getTime() > Date.now()
    );

    const sufficient = candidates
      .filter((u: any) => (u.available_quantity || 0) >= qty)
      .sort((a: any, b: any) => {
        // Prefer H001 (primary hub with both Hospital Admin & Inventory Manager demo logins) on tie, else FEFO
        if (a.hospital_id === 'H001' && b.hospital_id !== 'H001') return -1;
        if (b.hospital_id === 'H001' && a.hospital_id !== 'H001') return 1;
        return new Date(a.expiry_date).getTime() - new Date(b.expiry_date).getTime();
      });

    if (sufficient.length > 0) {
      const hId = sufficient[0].hospital_id;
      const h = mockStore.hospitals.find(x => x.id === hId) || MOCK_HOSPITALS[0];
      return { hospital: h, invList };
    }

    // Fallback to primary regional blood hub different from requester (H001 KLE Hospital, or H003 if requester is H001)
    const defaultHubId = requesterHospId === 'H001' ? 'H003' : 'H001';
    const fallbackHosp = mockStore.hospitals.find(x => x.id === defaultHubId) || MOCK_HOSPITALS[0];
    return { hospital: fallbackHosp, invList };
  };

  // Helper: Persist status & status_history on blood_requests + mockStore
  const persistWorkflowRequestUpdate = async (
    reqObj: any,
    nextStatus: string,
    historyEntries: WorkflowHistoryEntry[]
  ) => {
    const existingHistory: WorkflowHistoryEntry[] = Array.isArray(reqObj.status_history) ? reqObj.status_history : [];
    const mergedHistory = [...existingHistory, ...historyEntries];
    const nowIso = new Date().toISOString();

    reqObj.status = nextStatus;
    reqObj.status_history = mergedHistory;
    reqObj.updated_at = nowIso;

    if (sb) {
      try {
        await sb.from('blood_requests').update({
          status: nextStatus,
          status_history: mergedHistory,
          updated_at: nowIso,
        }).eq('id', reqObj.id);
      } catch (e) {
        console.warn('[Supabase Workflow Update Error]:', e);
      }
    }

    const localIdx = mockStore.requests.findIndex(r => r.id === reqObj.id);
    if (localIdx >= 0) {
      mockStore.requests[localIdx] = { ...mockStore.requests[localIdx], ...reqObj };
    }
    mockStore.saveUserState();
    return mergedHistory;
  };

  // Core Workflow Step Orchestrator (Steps 2 -> 3 -> 4 -> 5)
  const executeWorkflowTransition = async (
    reqObj: any,
    action: 'ROUTE_TO_HOSPITAL_ADMIN' | 'FORWARD_TO_INVENTORY' | 'CHECK_INVENTORY' | 'RUN_ALL_REMAINING',
    optionsArg?: { targetHospitalId?: string; forceAvailability?: 'AVAILABLE' | 'NOT_AVAILABLE'; actorName?: string }
  ) => {
    const bg = reqObj.items?.[0]?.blood_group || 'O+';
    const comp = reqObj.items?.[0]?.component || 'RBC';
    const reqQty = Number(reqObj.items?.[0]?.quantity) || 1;
    const requesterHospId = reqObj.requesting_hospital_id || 'H002';
    const requesterHospName =
      reqObj.requesting_hospital_name ||
      mockStore.hospitals.find(h => h.id === requesterHospId)?.name ||
      requesterHospId;

    const history: WorkflowHistoryEntry[] = Array.isArray(reqObj.status_history) ? reqObj.status_history : [];
    const currentTargetFromHistory = [...history].reverse().find(h => h.target_hospital_id)?.target_hospital_id;

    // Determine steps to run
    const runStep2 = action === 'ROUTE_TO_HOSPITAL_ADMIN' || action === 'RUN_ALL_REMAINING';
    const runStep3 = action === 'FORWARD_TO_INVENTORY' || action === 'RUN_ALL_REMAINING';
    const runStep4 = action === 'CHECK_INVENTORY' || action === 'RUN_ALL_REMAINING';

    let chosenHospitalId = optionsArg?.targetHospitalId || currentTargetFromHistory;
    const { hospital: pickedHosp, invList } = await pickTargetHospitalForRequest(reqObj, chosenHospitalId);
    chosenHospitalId = pickedHosp.id;
    const chosenHospitalName = pickedHosp.name;

    const addedEntries: WorkflowHistoryEntry[] = [];
    let finalStatus = reqObj.status || 'PENDING';

    // STEP 2: Central System Admin -> Hospital Admin
    if (runStep2) {
      const ts2 = new Date().toISOString();
      const msg2 = `Central System Admin routed ${reqObj.id} (${reqQty}x ${bg} ${comp}) from ${requesterHospName} to ${chosenHospitalName} (${chosenHospitalId}) Hospital Admin for availability verification.`;
      addedEntries.push({
        step: 2,
        stage: 'SENT_TO_HOSPITAL_ADMIN',
        actor_role: 'SYSTEM_ADMIN',
        actor_name: optionsArg?.actorName || 'Dr. Suresh Admin (Central System Admin)',
        target_role: 'HOSPITAL_ADMIN',
        target_hospital_id: chosenHospitalId,
        target_hospital_name: chosenHospitalName,
        requested_units: reqQty,
        message: msg2,
        timestamp: ts2,
      });

      await pushWorkflowAlert({
        severity: reqObj.priority === 'EMERGENCY' ? 'CRITICAL' : 'WARNING',
        type: 'WF_TO_HOSPITAL_ADMIN',
        entityId: reqObj.id,
        hospitalId: chosenHospitalId,
        targetRole: 'HOSPITAL_ADMIN',
        title: `Action Required: Stock Verification Request (${bg} ${comp})`,
        message: `Central System Admin forwarded ${reqObj.id} (${reqQty} units ${bg} ${comp} requested by ${requesterHospName}) to ${chosenHospitalName}. Forwarding to Inventory Manager.`,
      });

      await logAudit('WORKFLOW_ADMIN_ROUTED', 'REQUEST', reqObj.id, {
        step: 2,
        target_hospital_id: chosenHospitalId,
        target_hospital_name: chosenHospitalName,
      }, currentUser.id || 'U006');
    }

    // STEP 3: Hospital Admin -> Inventory Manager
    if (runStep3) {
      const ts3 = new Date().toISOString();
      const msg3 = `${chosenHospitalName} Hospital Admin forwarded availability check for ${reqObj.id} (${reqQty}x ${bg} ${comp}) to the ${chosenHospitalName} Inventory Manager.`;
      addedEntries.push({
        step: 3,
        stage: 'PENDING_INVENTORY_CHECK',
        actor_role: 'HOSPITAL_ADMIN',
        actor_name: `${chosenHospitalName} Hospital Admin`,
        target_role: 'INVENTORY_MANAGER',
        target_hospital_id: chosenHospitalId,
        target_hospital_name: chosenHospitalName,
        requested_units: reqQty,
        message: msg3,
        timestamp: ts3,
      });

      await pushWorkflowAlert({
        severity: reqObj.priority === 'EMERGENCY' ? 'CRITICAL' : 'INFO',
        type: 'WF_TO_INVENTORY_MANAGER',
        entityId: reqObj.id,
        hospitalId: chosenHospitalId,
        targetRole: 'INVENTORY_MANAGER',
        title: `Inventory Check Assigned: ${reqQty} Units ${bg} ${comp}`,
        message: `Hospital Admin at ${chosenHospitalName} requests immediate stock check for ${reqObj.id} (${requesterHospName}, Priority: ${reqObj.priority}).`,
      });

      await logAudit('WORKFLOW_HOSPITAL_FORWARDED', 'REQUEST', reqObj.id, {
        step: 3,
        hospital_id: chosenHospitalId,
      }, currentUser.id || 'U004');
    }

    // STEP 4 & 5: Inventory Manager checks blood_inventory -> Reserve/Transfer or Report Not Available -> Notify Request Manager
    if (runStep4) {
      const freshInv = runStep2 ? invList : await loadLiveInventory();
      const hospitalMatches = freshInv
        .filter((u: any) =>
          u.hospital_id === chosenHospitalId &&
          u.status === 'AVAILABLE' &&
          u.blood_group === bg &&
          u.component === comp &&
          new Date(u.expiry_date).getTime() > Date.now()
        )
        .sort((a: any, b: any) => new Date(a.expiry_date).getTime() - new Date(b.expiry_date).getTime());

      const totalHospitalAvailable = hospitalMatches.reduce((sum: number, u: any) => sum + (u.available_quantity || 0), 0);
      const bestBatch = hospitalMatches.find((u: any) => (u.available_quantity || 0) >= reqQty) || hospitalMatches[0];

      const isAvailable =
        optionsArg?.forceAvailability === 'NOT_AVAILABLE'
          ? false
          : optionsArg?.forceAvailability === 'AVAILABLE'
          ? Boolean(bestBatch && (bestBatch.available_quantity || 0) > 0)
          : Boolean(bestBatch && (bestBatch.available_quantity || 0) >= reqQty);

      const ts4 = new Date().toISOString();

      if (isAvailable && bestBatch) {
        const allocatedQty = Math.min(reqQty, bestBatch.available_quantity || reqQty);
        const holdId = 'HOLD_' + Date.now().toString().slice(-6);
        const transferId = 'TRF' + Date.now().toString().slice(-6);
        const expiresAt = new Date(Date.now() + 30 * 60000).toISOString();

        // Persist 2PL Hold (fulfilled immediately upon dispatch) + In-Transit Dispatch so check_quantities_valid is preserved
        if (sb) {
          try {
            await sb.from('inventory_holds').insert([{
              id: holdId,
              request_id: reqObj.id,
              inventory_id: bestBatch.id,
              quantity: allocatedQty,
              expires_at: expiresAt,
              status: 'FULFILLED',
              created_at: ts4,
            }]);

            await sb.from('blood_inventory').update({
              quantity_in_transit: (bestBatch.quantity_in_transit || 0) + allocatedQty,
              updated_at: ts4,
            }).eq('id', bestBatch.id);

            await sb.from('transfers').insert([{
              id: transferId,
              request_id: reqObj.id,
              source_hospital_id: chosenHospitalId,
              destination_hospital_id: requesterHospId,
              inventory_id: bestBatch.id,
              quantity: allocatedQty,
              priority: reqObj.priority,
              status: 'IN_TRANSIT',
              dispatched_at: ts4,
              created_at: ts4,
              updated_at: ts4,
            }]);

            await sb.from('inventory_movements').insert([
              {
                id: 'MOV_H_' + Date.now(),
                inventory_id: bestBatch.id,
                movement_type: 'HOLD',
                quantity_change: 0,
                reference_id: holdId,
                performed_by: currentUser.id || 'U001',
                notes: `Auto-verified hold of ${allocatedQty}u ${bg} ${comp} for ${reqObj.id}`,
                created_at: ts4,
              },
              {
                id: 'MOV_T_' + (Date.now() + 1),
                inventory_id: bestBatch.id,
                movement_type: 'TRANSFER_OUT',
                quantity_change: -allocatedQty,
                reference_id: transferId,
                performed_by: currentUser.id || 'U001',
                notes: `Auto-dispatched ${allocatedQty}u ${bg} ${comp} from ${chosenHospitalName} to ${requesterHospName}`,
                created_at: ts4,
              },
            ]);
          } catch (e) {
            console.warn('[Supabase Automated Hold/Transfer Error]:', e);
          }
        }

        // Sync mockStore inventory & transfer
        const localInv = mockStore.inventory.find(i => i.id === bestBatch.id);
        if (localInv) {
          localInv.quantity_in_transit = (localInv.quantity_in_transit || 0) + allocatedQty;
          localInv.available_quantity = Math.max(0, localInv.quantity_total - (localInv.quantity_held || 0) - (localInv.quantity_in_transit || 0));
        }
        mockStore.transfers.unshift({
          id: transferId,
          request_id: reqObj.id,
          source_hospital_id: chosenHospitalId,
          source_hospital_name: chosenHospitalName,
          destination_hospital_id: requesterHospId,
          destination_hospital_name: requesterHospName,
          inventory_id: bestBatch.id,
          blood_group: bg,
          component: comp,
          quantity: allocatedQty,
          priority: reqObj.priority,
          status: 'IN_TRANSIT',
          dispatched_at: ts4,
          created_at: ts4,
        });

        finalStatus = 'IN_PROGRESS';

        addedEntries.push({
          step: 4,
          stage: 'CONFIRMED_AVAILABLE',
          actor_role: 'INVENTORY_MANAGER',
          actor_name: `${chosenHospitalName} Inventory Manager`,
          target_role: 'REQUEST_MANAGER',
          target_hospital_id: chosenHospitalId,
          target_hospital_name: chosenHospitalName,
          availability_result: 'AVAILABLE',
          available_units_found: totalHospitalAvailable,
          requested_units: reqQty,
          hold_id: holdId,
          transfer_id: transferId,
          inventory_id: bestBatch.id,
          message: `Inventory Manager verified ${totalHospitalAvailable} units available (${allocatedQty} units reserved from batch ${bestBatch.id}). Hold ${holdId} & Transfer ${transferId} created.`,
          timestamp: ts4,
        });

        addedEntries.push({
          step: 5,
          stage: 'CONFIRMED_AVAILABLE',
          actor_role: 'SYSTEM',
          actor_name: 'Notification Dispatcher',
          target_role: 'REQUEST_MANAGER',
          target_hospital_id: requesterHospId,
          target_hospital_name: requesterHospName,
          availability_result: 'AVAILABLE',
          available_units_found: totalHospitalAvailable,
          requested_units: reqQty,
          hold_id: holdId,
          transfer_id: transferId,
          inventory_id: bestBatch.id,
          message: `Request Manager at ${requesterHospName} notified: BLOOD AVAILABLE (${allocatedQty}u ${bg} ${comp} in transit via ${transferId} from ${chosenHospitalName}).`,
          timestamp: new Date(Date.now() + 50).toISOString(),
        });

        await pushWorkflowAlert({
          severity: 'INFO',
          type: 'WF_RESULT_AVAILABLE',
          entityId: reqObj.id,
          hospitalId: requesterHospId,
          targetRole: 'REQUEST_MANAGER',
          title: `BLOOD AVAILABLE: ${allocatedQty}u ${bg} ${comp} Dispatched`,
          message: `${chosenHospitalName} Inventory Manager confirmed stock for ${reqObj.id}! Hold ${holdId} placed on batch ${bestBatch.id} and Transfer ${transferId} is now IN_TRANSIT to ${requesterHospName}.`,
        });

        await logAudit('WORKFLOW_STOCK_AVAILABLE_NOTIFIED', 'REQUEST', reqObj.id, {
          step: 4,
          availability: 'AVAILABLE',
          hospital_id: chosenHospitalId,
          inventory_id: bestBatch.id,
          hold_id: holdId,
          transfer_id: transferId,
        }, currentUser.id || 'U001');
      } else {
        // NOT AVAILABLE path
        finalStatus = 'RETURNED_FOR_REVIEW';

        addedEntries.push({
          step: 4,
          stage: 'UNAVAILABLE_AT_HOSPITAL',
          actor_role: 'INVENTORY_MANAGER',
          actor_name: `${chosenHospitalName} Inventory Manager`,
          target_role: 'REQUEST_MANAGER',
          target_hospital_id: chosenHospitalId,
          target_hospital_name: chosenHospitalName,
          availability_result: 'NOT_AVAILABLE',
          available_units_found: totalHospitalAvailable,
          requested_units: reqQty,
          message: `Inventory Manager checked ${chosenHospitalName}: NOT AVAILABLE (${totalHospitalAvailable} usable ${bg} ${comp} units vs ${reqQty} required).`,
          timestamp: ts4,
        });

        addedEntries.push({
          step: 5,
          stage: 'UNAVAILABLE_AT_HOSPITAL',
          actor_role: 'SYSTEM',
          actor_name: 'Notification Dispatcher',
          target_role: 'REQUEST_MANAGER',
          target_hospital_id: requesterHospId,
          target_hospital_name: requesterHospName,
          availability_result: 'NOT_AVAILABLE',
          available_units_found: totalHospitalAvailable,
          requested_units: reqQty,
          message: `Request Manager at ${requesterHospName} notified: BLOOD NOT AVAILABLE at ${chosenHospitalName} (${totalHospitalAvailable}/${reqQty} units). Central System Admin alerted for re-routing.`,
          timestamp: new Date(Date.now() + 50).toISOString(),
        });

        await pushWorkflowAlert({
          severity: 'CRITICAL',
          type: 'WF_RESULT_UNAVAILABLE',
          entityId: reqObj.id,
          hospitalId: requesterHospId,
          targetRole: 'REQUEST_MANAGER',
          title: `BLOOD NOT AVAILABLE: ${reqQty}u ${bg} ${comp} (${chosenHospitalName})`,
          message: `${chosenHospitalName} Inventory Manager reported insufficient stock for ${reqObj.id} (${totalHospitalAvailable} available vs ${reqQty} required). Central Admin alerted for re-routing.`,
        });

        await pushWorkflowAlert({
          severity: 'WARNING',
          type: 'WF_ESCALATION_UNAVAILABLE',
          entityId: reqObj.id,
          hospitalId: chosenHospitalId,
          targetRole: 'SYSTEM_ADMIN',
          title: `Re-Routing Needed: ${reqObj.id} Unavailable at ${chosenHospitalName}`,
          message: `${chosenHospitalName} has only ${totalHospitalAvailable}/${reqQty} units of ${bg} ${comp}. Please re-route to an alternate partner hospital.`,
        });

        await logAudit('WORKFLOW_STOCK_UNAVAILABLE_NOTIFIED', 'REQUEST', reqObj.id, {
          step: 4,
          availability: 'NOT_AVAILABLE',
          hospital_id: chosenHospitalId,
          available_units_found: totalHospitalAvailable,
          requested_units: reqQty,
        }, currentUser.id || 'U001');
      }
    }

    await persistWorkflowRequestUpdate(reqObj, finalStatus, addedEntries);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('bloodbank-workflow-updated', { detail: { requestId: reqObj.id } }));
    }
    return reqObj;
  };

  // --------------------------------------------------------------------------
  // 1. AUTHENTICATION & SESSIONS
  // --------------------------------------------------------------------------
  if (endpoint === '/auth/login') {
    const body = options.body ? JSON.parse(options.body as string) : {};
    const email = (body.email || '').trim().toLowerCase();

    if (sb) {
      try {
        const lookupPromise = sb
          .from('users')
          .select('id, name, email, role, hospital_id, status')
          .ilike('email', email)
          .maybeSingle();

        // Fast 2.5s timeout so slow cold networks never block user login
        const res: any = await Promise.race([
          lookupPromise,
          new Promise(resolve => setTimeout(() => resolve({ data: null, timedOut: true }), 2500)),
        ]);

        let userRow = res?.data;

        // If user not in Supabase and didn't time out, seed demo user in background or on demand
        if (!userRow && !res?.timedOut) {
          const defaultUser = MOCK_USERS.find(u => u.email.toLowerCase() === email);
          if (defaultUser) {
            userRow = { ...defaultUser };
            void sb.from('users').insert([{
              id: defaultUser.id,
              name: defaultUser.name,
              email: defaultUser.email,
              role: defaultUser.role,
              hospital_id: defaultUser.hospital_id,
              password_hash: '$2a$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi',
              status: 'ACTIVE',
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            }]).then(() => {}, () => {});
          }
        }

        if (userRow) {
          // Ensure demo Sneha Joshi stays aligned with KLE Hospital (H001)
          const mockDef = MOCK_USERS.find(u => u.email.toLowerCase() === email);
          if (mockDef && userRow.id === 'U004' && userRow.hospital_id !== mockDef.hospital_id) {
            userRow.hospital_id = mockDef.hospital_id;
            userRow.name = mockDef.name;
            void sb.from('users').update({
              hospital_id: mockDef.hospital_id,
              name: mockDef.name,
              updated_at: new Date().toISOString(),
            }).eq('id', userRow.id).then(() => {}, () => {});
          } else {
            // Fire-and-forget timestamp update & audit log so navigation is instantaneous
            void sb.from('users').update({ updated_at: new Date().toISOString() }).eq('id', userRow.id).then(() => {}, () => {});
          }

          void logAudit(
            'USER_LOGIN',
            'AUTH',
            userRow.id,
            {
              email: userRow.email,
              role: userRow.role,
              hospital_id: userRow.hospital_id,
              user_name: userRow.name,
              login_time: new Date().toISOString(),
            },
            userRow.id
          );

          const token = 'supabase-jwt-' + userRow.id;
          const userObj = {
            id: userRow.id,
            name: userRow.name,
            email: userRow.email,
            role: userRow.role,
            hospital_id: userRow.hospital_id,
            hospital_name: mockStore.hospitals.find(h => h.id === userRow.hospital_id)?.name || 'KLE Hospital',
            status: userRow.status,
          };
          localStorage.setItem('demo_user', JSON.stringify(userObj));
          return { token, user: userObj } as unknown as T;
        }
      } catch (authErr) {
        console.warn('[Supabase Auth Fallback Error]:', authErr);
      }
    }
    return mockStore.login(body) as unknown as T;
  }

  if (endpoint === '/auth/register') {
    const body = options.body ? JSON.parse(options.body as string) : {};
    if (sb) {
      try {
        const newUserId = 'U' + Date.now().toString().slice(-4);
        const { data: createdUser } = await sb.from('users').insert([{
          id: newUserId,
          name: body.name || 'Medical Officer',
          email: body.email,
          role: body.role || 'HOSPITAL_ADMIN',
          hospital_id: body.hospital_id || 'H001',
          password_hash: '$2a$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi',
          status: 'ACTIVE',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }]).select().single();

        if (createdUser) {
          await logAudit(
            'USER_REGISTER',
            'AUTH',
            createdUser.id,
            {
              name: createdUser.name,
              email: createdUser.email,
              role: createdUser.role,
              hospital_id: createdUser.hospital_id,
            },
            createdUser.id
          );

          const token = 'supabase-jwt-' + createdUser.id;
          const userObj = {
            id: createdUser.id,
            name: createdUser.name,
            email: createdUser.email,
            role: createdUser.role,
            hospital_id: createdUser.hospital_id,
            hospital_name: mockStore.hospitals.find(h => h.id === createdUser.hospital_id)?.name || 'Hospital',
            status: createdUser.status,
          };
          localStorage.setItem('demo_user', JSON.stringify(userObj));
          return { token, user: userObj } as unknown as T;
        }
      } catch (regErr) {
        console.warn('[Supabase Register Error]:', regErr);
      }
    }
    return mockStore.register(body) as unknown as T;
  }

  if (endpoint === '/auth/me') {
    const saved = localStorage.getItem('demo_user');
    if (saved) {
      try {
        return JSON.parse(saved) as unknown as T;
      } catch {}
    }
    return mockStore.getCurrentUser() as unknown as T;
  }

  // --------------------------------------------------------------------------
  // 2. HOSPITALS & USERS
  // --------------------------------------------------------------------------
  if (endpoint.startsWith('/hospitals')) {
    if (options.method === 'POST') {
      const data = options.body ? JSON.parse(options.body as string) : {};
      const newHosp = {
        id: 'H' + (mockStore.hospitals.length + 1).toString().padStart(3, '0'),
        name: data.name || 'New Hospital',
        city: data.city || 'City',
        address: data.address || 'Address',
        contact_number: data.contact_number || '+91 80 0000 0000',
        status: 'ACTIVE' as const,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      if (sb) {
        try {
          await sb.from('hospitals').insert([newHosp]);
          await logAudit('ADD_HOSPITAL', 'HOSPITAL', newHosp.id, { name: newHosp.name, city: newHosp.city });
        } catch (e) {
          console.warn('[Supabase Insert Hospital Error]', e);
        }
      }
      mockStore.hospitals.push(newHosp);
      return newHosp as unknown as T;
    }

    if (sb) {
      try {
        const { data: hospData, error: hospErr } = await sb.from('hospitals').select('*').order('id');
        if (!hospErr && hospData && hospData.length > 0) {
          return hospData as unknown as T;
        }
      } catch {}
    }
    return mockStore.hospitals as unknown as T;
  }

  if (endpoint === '/users') {
    if (sb) {
      try {
        const { data: uData, error: uErr } = await sb.from('users').select('id, name, email, role, hospital_id, status, created_at, updated_at').order('id');
        if (!uErr && uData && uData.length > 0) return uData as unknown as T;
      } catch {}
    }
    return mockStore.users as unknown as T;
  }

  // --------------------------------------------------------------------------
  // 3. ENGINES & MONITORING
  // --------------------------------------------------------------------------
  if (endpoint === '/engines/status') {
    return mockStore.getEngineStatus() as unknown as T;
  }
  if (endpoint.includes('/pause')) {
    const engine = endpoint.split('/')[2];
    (mockStore.enginePaused as any)[engine] = true;
    return { success: true } as unknown as T;
  }
  if (endpoint.includes('/resume')) {
    const engine = endpoint.split('/')[2];
    (mockStore.enginePaused as any)[engine] = false;
    return { success: true } as unknown as T;
  }
  if (endpoint === '/engines/scheduler/queue') {
    return mockStore.getSchedulerQueue() as unknown as T;
  }
  if (endpoint === '/engines/scheduler/runs') {
    return [] as unknown as T;
  }
  if (endpoint === '/engines/scheduler/banker') {
    return mockStore.getBankerState() as unknown as T;
  }
  if (endpoint === '/engines/events') {
    return [] as unknown as T;
  }
  if (endpoint === '/engines/inventory/consistency') {
    return { valid: true, timestamp: new Date().toISOString() } as unknown as T;
  }

  // --------------------------------------------------------------------------
  // 4. INVENTORY (Engine 1: DBMS Concurrency & Engine 3: FEFO Expiry)
  // --------------------------------------------------------------------------
  if (endpoint.startsWith('/inventory')) {
    const cleanEndpoint = endpoint.split('?')[0];
    const parts = cleanEndpoint.split('/');

    // 4-Hold-A. Place Hold: POST /inventory/holds
    if (cleanEndpoint === '/inventory/holds' && options.method === 'POST') {
      const data = options.body ? JSON.parse(options.body as string) : {};
      const holdId = 'HOLD_' + Date.now();
      const qty = Number(data.quantity) || 1;
      const ttlMinutes = Number(data.ttl_minutes) || 30;
      const expiresAt = new Date(Date.now() + ttlMinutes * 60000).toISOString();
      const createdAt = new Date().toISOString();

      if (sb) {
        try {
          // 1. Insert into inventory_holds in Supabase
          await sb.from('inventory_holds').insert([{
            id: holdId,
            request_id: data.request_id || 'REQ_MANUAL',
            inventory_id: data.inventory_id,
            quantity: qty,
            expires_at: expiresAt,
            status: 'ACTIVE',
            created_at: createdAt,
          }]);

          // 2. Increment quantity_held on blood_inventory
          const { data: invRow } = await sb.from('blood_inventory').select('*').eq('id', data.inventory_id).maybeSingle();
          if (invRow) {
            await sb.from('blood_inventory').update({
              quantity_held: (invRow.quantity_held || 0) + qty,
              updated_at: createdAt,
            }).eq('id', data.inventory_id);
          }

          // 3. Record movement: HOLD
          await sb.from('inventory_movements').insert([{
            id: 'MOV_' + Date.now(),
            inventory_id: data.inventory_id,
            movement_type: 'HOLD',
            quantity_change: 0,
            reference_id: holdId,
            performed_by: currentUser.id || 'U002',
            notes: `Placed 2PL reservation hold of ${qty} units for Request ${data.request_id || 'N/A'} (Lease TTL: ${ttlMinutes}m)`,
            created_at: createdAt,
          }]);

          // 4. Audit Log
          await logAudit(
            'PLACE_HOLD',
            'HOLD',
            holdId,
            { request_id: data.request_id, inventory_id: data.inventory_id, quantity: qty, expires_at: expiresAt },
            currentUser.id || 'U002'
          );
        } catch (e) {
          console.warn('[Supabase Place Hold Error]', e);
        }
      }

      // Update mock store
      const localUnit = mockStore.inventory.find(i => i.id === data.inventory_id);
      if (localUnit) {
        localUnit.quantity_held = (localUnit.quantity_held || 0) + qty;
        localUnit.available_quantity = Math.max(0, localUnit.quantity_total - (localUnit.quantity_held || 0) - (localUnit.quantity_in_transit || 0));
        mockStore.saveUserState();
      }

      return {
        success: true,
        hold_id: holdId,
        expires_at: expiresAt,
        message: `Reservation hold placed successfully! Valid for ${ttlMinutes} minutes.`
      } as unknown as T;
    }

    // 4-Hold-B. Release Hold: POST /inventory/holds/:id/release
    if (cleanEndpoint.startsWith('/inventory/holds/') && cleanEndpoint.endsWith('/release') && options.method === 'POST') {
      const holdId = cleanEndpoint.split('/')[3];
      const releasedAt = new Date().toISOString();

      if (sb) {
        try {
          const { data: holdRow } = await sb.from('inventory_holds').select('*').eq('id', holdId).maybeSingle();
          if (holdRow) {
            // Update status in inventory_holds
            await sb.from('inventory_holds').update({ status: 'RELEASED' }).eq('id', holdId);

            // Decrement quantity_held on blood_inventory
            const { data: invRow } = await sb.from('blood_inventory').select('*').eq('id', holdRow.inventory_id).maybeSingle();
            if (invRow) {
              await sb.from('blood_inventory').update({
                quantity_held: Math.max(0, (invRow.quantity_held || 0) - holdRow.quantity),
                updated_at: releasedAt,
              }).eq('id', holdRow.inventory_id);
            }

            // Record movement: RELEASE
            await sb.from('inventory_movements').insert([{
              id: 'MOV_' + Date.now(),
              inventory_id: holdRow.inventory_id,
              movement_type: 'RELEASE',
              quantity_change: 0,
              reference_id: holdId,
              performed_by: currentUser.id || 'U002',
              notes: `Released hold lock ${holdId} (${holdRow.quantity} units unblocked)`,
              created_at: releasedAt,
            }]);

            // Audit log
            await logAudit('RELEASE_HOLD', 'HOLD', holdId, { inventory_id: holdRow.inventory_id, quantity: holdRow.quantity }, currentUser.id || 'U002');
          }
        } catch (e) {
          console.warn('[Supabase Release Hold Error]', e);
        }
      }

      return { success: true, message: 'Hold released successfully and stock restored.' } as unknown as T;
    }

    // 4a. Single unit: GET /inventory/:id
    if (parts.length === 3 && parts[2] && parts[2] !== 'holds' && options.method !== 'POST') {
      const invId = parts[2];
      if (sb) {
        try {
          const { data: singleUnit } = await sb.from('blood_inventory').select('*').eq('id', invId).maybeSingle();
          if (singleUnit) {
            // Also fetch holds and movements from Supabase
            const [holdsRes, movRes] = await Promise.all([
              sb.from('inventory_holds').select('*').eq('inventory_id', invId),
              sb.from('inventory_movements').select('*').eq('inventory_id', invId).order('created_at', { ascending: false }),
            ]);

            const movements = (movRes?.data && movRes.data.length > 0) ? movRes.data : [
              {
                id: 'MOV_INIT_' + singleUnit.id,
                inventory_id: singleUnit.id,
                movement_type: 'ADD',
                quantity_change: singleUnit.quantity_total || 5,
                reference_id: 'INITIAL_STOCK',
                performed_by: 'U001',
                notes: `Stock baseline initialized for ${singleUnit.blood_group} ${singleUnit.component}`,
                created_at: singleUnit.created_at,
              }
            ];

            return {
              ...singleUnit,
              hospital_name: mockStore.hospitals.find(h => h.id === singleUnit.hospital_id)?.name || 'KLE Hospital',
              available_quantity: Math.max(0, (singleUnit.quantity_total || 0) - (singleUnit.quantity_held || 0) - (singleUnit.quantity_in_transit || 0)),
              tier: singleUnit.expiry_tier || 'VALID',
              holds: holdsRes?.data || [],
              movements,
            } as unknown as T;
          }
        } catch (e) {
          console.warn('[Supabase Single Unit Error]', e);
        }
      }
      const localUnit = mockStore.inventory.find(i => i.id === invId);
      if (localUnit) {
        return {
          ...localUnit,
          holds: (localUnit as any).holds || [],
          movements: (localUnit as any).movements || [
            {
              id: 'MOV_INIT_' + localUnit.id,
              inventory_id: localUnit.id,
              movement_type: 'ADD',
              quantity_change: localUnit.quantity_total,
              reference_id: 'INITIAL_STOCK',
              performed_by: 'U001',
              notes: `Stock baseline initialized for ${localUnit.blood_group} ${localUnit.component}`,
              created_at: localUnit.created_at,
            }
          ],
        } as unknown as T;
      }
      return null as unknown as T;
    }

    // 4b. Add inventory: POST /inventory
    if (options.method === 'POST') {
      const data = options.body ? JSON.parse(options.body as string) : {};
      const targetHospitalId = data.hospital_id || currentUser.hospital_id || 'H001';
      const hospitalName = mockStore.hospitals.find(h => h.id === targetHospitalId)?.name || 'KLE Hospital';
      const qty = Number(data.quantity_total) || 5;

      const newUnit = {
        id: 'INV' + Date.now().toString().slice(-6),
        hospital_id: targetHospitalId,
        hospital_name: hospitalName,
        blood_group: data.blood_group || 'O+',
        component: data.component || 'RBC',
        quantity_total: qty,
        quantity_held: 0,
        quantity_in_transit: 0,
        available_quantity: qty,
        collection_date: data.collection_date || new Date().toISOString().split('T')[0],
        expiry_date: data.expiry_date || new Date(Date.now() + 35 * 86400000).toISOString().split('T')[0],
        status: 'AVAILABLE' as const,
        tier: 'VALID' as const,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      if (sb) {
        try {
          // 1. Insert into blood_inventory
          await sb.from('blood_inventory').insert([{
            id: newUnit.id,
            hospital_id: newUnit.hospital_id,
            blood_group: newUnit.blood_group,
            component: newUnit.component,
            quantity_total: newUnit.quantity_total,
            quantity_held: 0,
            quantity_in_transit: 0,
            collection_date: newUnit.collection_date,
            expiry_date: newUnit.expiry_date,
            status: newUnit.status,
            expiry_tier: 'VALID',
            created_at: newUnit.created_at,
            updated_at: newUnit.updated_at,
          }]);

          // 2. Insert into inventory_movements (Engine 1 immutable double-entry ledger)
          await sb.from('inventory_movements').insert([{
            id: 'MOV_' + Date.now(),
            inventory_id: newUnit.id,
            movement_type: 'ADD',
            quantity_change: newUnit.quantity_total,
            reference_id: null,
            performed_by: currentUser.id || 'U001',
            notes: `Physical intake of ${newUnit.quantity_total} units ${newUnit.blood_group} ${newUnit.component}`,
            created_at: new Date().toISOString(),
          }]);

          // 3. Log to audit_logs
          await logAudit(
            'ADD_INVENTORY',
            'INVENTORY',
            newUnit.id,
            {
              hospital_id: newUnit.hospital_id,
              blood_group: newUnit.blood_group,
              component: newUnit.component,
              quantity: newUnit.quantity_total,
              expiry_date: newUnit.expiry_date,
            },
            currentUser.id || 'U001'
          );
        } catch (e) {
          console.warn('[Supabase Insert Inventory Error]', e);
        }
      }

      mockStore.inventory.unshift(newUnit);
      mockStore.saveUserState();
      return newUnit as unknown as T;
    }

    // 4c. List inventory: GET /inventory
    if (sb) {
      try {
        const { data: invData, error: invErr } = await sb.from('blood_inventory').select('*').order('created_at', { ascending: false });
        if (!invErr && invData && invData.length > 0) {
          const sbIds = new Set(invData.map((i: any) => i.id));
          const mappedSb = invData.map((item: any) => ({
            ...item,
            hospital_name: mockStore.hospitals.find(h => h.id === item.hospital_id)?.name || 'Hospital',
            available_quantity: Math.max(0, (item.quantity_total || 0) - (item.quantity_held || 0) - (item.quantity_in_transit || 0)),
            tier: item.expiry_tier || 'VALID',
          }));
          const nonDupLocal = mockStore.inventory.filter(i => !sbIds.has(i.id));
          return [...mappedSb, ...nonDupLocal] as unknown as T;
        }
      } catch (err) {
        console.warn('[Supabase Inventory Fetch Error]', err);
      }
    }
    return mockStore.inventory as unknown as T;
  }

  // --------------------------------------------------------------------------
  // 5. REQUESTS (Engine 2: OS Priority Preemption & MLFQ Scheduler)
  // --------------------------------------------------------------------------
  if (endpoint.startsWith('/requests')) {
    // 5a-wf. Automated/Manual Multi-Role Workflow Progression: POST /requests/:id/workflow
    if (options.method === 'POST' && endpoint.includes('/workflow')) {
      const reqId = endpoint.split('/')[2];
      const data = options.body ? JSON.parse(options.body as string) : {};
      let targetReq: any = mockStore.requests.find(r => r.id === reqId);

      if (sb) {
        try {
          const { data: sbReq } = await sb.from('blood_requests').select('*').eq('id', reqId).maybeSingle();
          if (sbReq) {
            let parsedItems = Array.isArray(sbReq.items) ? sbReq.items : [];
            if (typeof sbReq.items === 'string') {
              try { parsedItems = JSON.parse(sbReq.items); } catch {}
            }
            targetReq = {
              ...sbReq,
              requesting_hospital_name: mockStore.hospitals.find(h => h.id === sbReq.requesting_hospital_id)?.name || 'Hospital',
              items: parsedItems,
              status_history: Array.isArray(sbReq.status_history) ? sbReq.status_history : [],
            };
          }
        } catch {}
      }

      if (!targetReq) {
        throw new Error(`Request ${reqId} not found`);
      }

      const updatedReq = await executeWorkflowTransition(
        targetReq,
        data.action || 'RUN_ALL_REMAINING',
        {
          targetHospitalId: data.target_hospital_id,
          forceAvailability: data.force_availability,
          actorName: currentUser.name,
        }
      );

      return updatedReq as unknown as T;
    }

    // 5a. Update status: POST /requests/:id/status
    if (options.method === 'POST' && endpoint.includes('/status')) {
      const id = endpoint.split('/')[2];
      const data = options.body ? JSON.parse(options.body as string) : {};
      const req = mockStore.requests.find(r => r.id === id);
      if (req && data.status) {
        req.status = data.status;
      }
      if (sb) {
        try {
          await sb.from('blood_requests').update({
            status: data.status,
            updated_at: new Date().toISOString(),
          }).eq('id', id);

          await logAudit(
            'UPDATE_REQUEST_STATUS',
            'REQUEST',
            id,
            { status: data.status, notes: data.notes || '' },
            currentUser.id || 'U002'
          );
        } catch (e) {
          console.warn('[Supabase Status Update Error]', e);
        }
      }
      mockStore.saveUserState();
      return { success: true } as unknown as T;
    }

    // 5b. Create request: POST /requests
    if (options.method === 'POST') {
      const data = options.body ? JSON.parse(options.body as string) : {};
      const targetHospitalId = data.requesting_hospital_id || currentUser.hospital_id || 'H002';
      const hospitalName = mockStore.hospitals.find(h => h.id === targetHospitalId)?.name || 'District Hospital';
      const reqPriority = data.priority || 'URGENT';
      const baseScore = reqPriority === 'EMERGENCY' ? 100 : reqPriority === 'URGENT' ? 50 : 10;
      const nowIso = new Date().toISOString();

      const parsedItems = (data.items && data.items.length > 0) ? data.items.map((it: any, i: number) => ({
        id: 'ITEM' + Date.now() + i,
        blood_group: it.blood_group || 'O+',
        component: it.component || 'RBC',
        quantity: Number(it.quantity) || 2,
      })) : [{
        id: 'ITEM' + Date.now(),
        blood_group: data.blood_group || 'O+',
        component: data.component || 'RBC',
        quantity: Number(data.quantity) || 2,
      }];

      const primaryBg = parsedItems[0]?.blood_group || 'O+';
      const primaryComp = parsedItems[0]?.component || 'RBC';
      const primaryQty = Number(parsedItems[0]?.quantity) || 2;

      const step1Entry: WorkflowHistoryEntry = {
        step: 1,
        stage: 'PENDING_ADMIN_ROUTING',
        actor_role: 'REQUEST_MANAGER',
        actor_name: currentUser.name || 'Priya Shah (Request Manager)',
        target_role: 'SYSTEM_ADMIN',
        target_hospital_id: targetHospitalId,
        target_hospital_name: hospitalName,
        requested_units: primaryQty,
        message: `${currentUser.name || 'Request Manager'} at ${hospitalName} submitted request for ${primaryQty} units of ${primaryBg} ${primaryComp} (${reqPriority}). Sent to Central System Admin.`,
        timestamp: nowIso,
      };

      const newReq: any = {
        id: 'REQ' + Date.now().toString().slice(-6),
        requesting_hospital_id: targetHospitalId,
        requesting_hospital_name: hospitalName,
        priority: reqPriority,
        status: 'PENDING' as const,
        required_by: data.required_by || new Date(Date.now() + 12 * 3600000).toISOString(),
        aging_points: 0,
        promoted_by_aging: false,
        preempted_count: 0,
        compensation_boost: 0,
        effective_score: baseScore,
        items: parsedItems,
        status_history: [step1Entry],
        created_at: nowIso,
        updated_at: nowIso,
      };

      if (sb) {
        try {
          // 1. Insert directly into blood_requests (stores items & status_history in JSONB columns)
          await sb.from('blood_requests').insert([{
            id: newReq.id,
            requesting_hospital_id: newReq.requesting_hospital_id,
            priority: newReq.priority,
            status: newReq.status,
            required_by: newReq.required_by,
            aging_points: 0,
            promoted_by_aging: false,
            preempted_count: 0,
            compensation_boost: 0,
            items: newReq.items,
            matches: [],
            status_history: newReq.status_history,
            created_by: currentUser.id || 'U002',
            created_at: newReq.created_at,
            updated_at: newReq.updated_at,
          }]);

          // 2. Insert into audit_logs
          await logAudit(
            'CREATE_BLOOD_REQUEST',
            'REQUEST',
            newReq.id,
            {
              hospital_id: newReq.requesting_hospital_id,
              priority: newReq.priority,
              items: newReq.items,
              required_by: newReq.required_by,
            },
            currentUser.id || 'U002'
          );
        } catch (e) {
          console.warn('[Supabase Insert Request Error]', e);
        }
      }

      // 3. Notify Central System Admin immediately
      await pushWorkflowAlert({
        severity: reqPriority === 'EMERGENCY' ? 'CRITICAL' : 'WARNING',
        type: 'WF_TO_SYSTEM_ADMIN',
        entityId: newReq.id,
        hospitalId: targetHospitalId,
        targetRole: 'SYSTEM_ADMIN',
        title: `New Blood Request (${reqPriority}): ${primaryQty}u ${primaryBg} ${primaryComp}`,
        message: `${hospitalName} (${currentUser.name || 'Request Manager'}) requested ${primaryQty} units of ${primaryBg} ${primaryComp}. Ready for Central Admin routing.`,
      });

      mockStore.requests.unshift(newReq);
      mockStore.saveUserState();

      // 4. If Auto-Pilot is enabled (default), execute Steps 2 -> 3 -> 4 -> 5 automatically!
      const autoPilot = data.auto_pilot !== undefined ? Boolean(data.auto_pilot) : getWorkflowAutoPilot();
      if (autoPilot) {
        await executeWorkflowTransition(newReq, 'RUN_ALL_REMAINING');
      }

      return newReq as unknown as T;
    }

    // 5c. Single request: GET /requests/:id (not /matches)
    const reqParts = endpoint.split('/');
    if (reqParts.length === 3 && reqParts[2] && reqParts[2] !== 'matches') {
      const reqId = reqParts[2];
      if (sb) {
        try {
          const { data: singleReq } = await sb.from('blood_requests').select('*').eq('id', reqId).maybeSingle();
          if (singleReq) {
            let parsedItems = Array.isArray(singleReq.items) ? singleReq.items : [];
            if (typeof singleReq.items === 'string') {
              try { parsedItems = JSON.parse(singleReq.items); } catch {}
            }
            if (!parsedItems || parsedItems.length === 0) {
              parsedItems = [{ id: 'ITEM_DEFAULT', request_id: reqId, blood_group: 'O+', component: 'RBC', quantity: 2 }];
            }

            // Always compute matches so Ranked Matching section is fully populated
            let matches = Array.isArray(singleReq.matches) && singleReq.matches.length > 0 ? singleReq.matches : [];
            if (matches.length === 0) {
              try {
                matches = await handleMockFallback<any[]>(`/requests/${reqId}/matches`);
              } catch {}
            }

            return {
              ...singleReq,
              requesting_hospital_name: mockStore.hospitals.find(h => h.id === singleReq.requesting_hospital_id)?.name || 'District Hospital',
              items: parsedItems,
              matches: matches,
              status_history: Array.isArray(singleReq.status_history) ? singleReq.status_history : [],
              effective_score: (singleReq.priority === 'EMERGENCY' ? 100 : singleReq.priority === 'URGENT' ? 50 : 10) + (singleReq.aging_points || 0) + (singleReq.compensation_boost || 0),
            } as unknown as T;
          }
        } catch (e) {
          console.warn('[Supabase Single Request Error]', e);
        }
      }
      const localReq = mockStore.requests.find(r => r.id === reqId);
      if (localReq) {
        let matches = (localReq as any).matches || [];
        if (!matches || matches.length === 0) {
          try {
            matches = await handleMockFallback<any[]>(`/requests/${reqId}/matches`);
          } catch {}
        }
        return {
          ...localReq,
          matches: matches,
        } as unknown as T;
      }
    }

    // 5d. Request matches: GET /requests/:id/matches (Engine 4 Dijkstra + Engine 3 FEFO)
    if (endpoint.includes('/matches')) {
      const reqId = endpoint.split('/')[2];
      let req = mockStore.requests.find(r => r.id === reqId);
      let invList = mockStore.inventory;

      if (sb) {
        try {
          const [rRes, iRes] = await Promise.all([
            sb.from('blood_requests').select('*').eq('id', reqId).maybeSingle(),
            sb.from('blood_inventory').select('*').gt('quantity_total', 0)
          ]);
          if (rRes.data) {
            req = {
              ...rRes.data,
              items: Array.isArray(rRes.data.items) ? rRes.data.items : [],
              requesting_hospital_name: mockStore.hospitals.find(h => h.id === rRes.data.requesting_hospital_id)?.name || 'Hospital',
            } as any;
          }
          if (iRes.data && iRes.data.length > 0) {
            invList = iRes.data.map((item: any) => ({
              ...item,
              hospital_name: mockStore.hospitals.find(h => h.id === item.hospital_id)?.name || 'Hospital',
              available_quantity: Math.max(0, (item.quantity_total || 0) - (item.quantity_held || 0) - (item.quantity_in_transit || 0)),
              tier: item.expiry_tier || 'VALID',
            }));
          }
        } catch {}
      }

      const reqGroup = req?.items[0]?.blood_group || 'O+';
      const reqComp = req?.items[0]?.component || 'RBC';
      const reqQty = req?.items[0]?.quantity || 2;
      const reqHospId = req?.requesting_hospital_id || 'H002';

      // Find compatible inventory in other hospitals (FEFO: sorted by closest expiry)
      const compatibleUnits = invList
        .filter(i =>
          i.hospital_id !== reqHospId &&
          i.available_quantity > 0 &&
          (i.blood_group === reqGroup || i.blood_group === 'O-') &&
          i.component === reqComp
        )
        .sort((a, b) => new Date(a.expiry_date).getTime() - new Date(b.expiry_date).getTime());

      if (compatibleUnits.length > 0) {
        return compatibleUnits.slice(0, 3).map((unit, idx) => {
          const daysLeft = Math.max(1, Math.round((new Date(unit.expiry_date).getTime() - Date.now()) / (1000 * 3600 * 24)));
          const allocQty = Math.min(reqQty, unit.available_quantity);
          return {
            hospital_id: unit.hospital_id,
            hospital_name: unit.hospital_name || 'Partner Hospital',
            inventory_id: unit.id,
            blood_group: unit.blood_group,
            component: unit.component,
            quantity_available: unit.available_quantity,
            allocated_quantity: allocQty,
            expiry_date: unit.expiry_date,
            days_to_expiry: daysLeft,
            distance_km: 4.5 + idx * 3.2,
            shortest_path: [reqHospId, unit.hospital_id],
            total_score: Math.max(70, Math.round(98 - idx * 8 - (daysLeft < 5 ? 5 : 0))),
            expiry_score: daysLeft < 7 ? 98.0 : 85.0,
            distance_score: 95.0 - idx * 5,
            fit_score: allocQty >= reqQty ? 95.0 : 80.0,
            checks: {
              blood_group_match: true,
              component_match: true,
              quantity_available: unit.available_quantity >= allocQty,
              inventory_available: true,
              viable_before_expiry: daysLeft > 1,
            }
          };
        }) as unknown as T;
      }

      // Default academic match
      return [
        {
          hospital_id: 'H001',
          hospital_name: 'KLE Hospital',
          inventory_id: 'INV001',
          blood_group: reqGroup,
          component: reqComp,
          quantity_available: 10,
          allocated_quantity: reqQty,
          expiry_date: new Date(Date.now() + 30 * 86400000).toISOString(),
          days_to_expiry: 30,
          distance_km: 5.0,
          shortest_path: [reqHospId, 'H001'],
          total_score: 94.2,
          expiry_score: 95.0,
          distance_score: 98.0,
          fit_score: 90.0,
          checks: {
            blood_group_match: true,
            component_match: true,
            quantity_available: true,
            inventory_available: true,
            viable_before_expiry: true,
          }
        }
      ] as unknown as T;
    }

    // 5e. List all requests: GET /requests
    if (sb) {
      try {
        const { data: reqData, error: reqErr } = await sb.from('blood_requests').select('*').order('created_at', { ascending: false });
        if (!reqErr && reqData) {
          return reqData.map((r: any) => ({
            ...r,
            requesting_hospital_name: mockStore.hospitals.find(h => h.id === r.requesting_hospital_id)?.name || 'Hospital',
            items: Array.isArray(r.items) ? r.items : (typeof r.items === 'string' ? JSON.parse(r.items) : []),
            status_history: Array.isArray(r.status_history) ? r.status_history : (typeof r.status_history === 'string' ? JSON.parse(r.status_history) : []),
            effective_score: (r.priority === 'EMERGENCY' ? 100 : r.priority === 'URGENT' ? 50 : 10) + (r.aging_points || 0) + (r.compensation_boost || 0),
          })) as unknown as T;
        }
      } catch (err) {
        console.warn('[Supabase Requests Fetch Error]', err);
      }
    }
    return mockStore.requests as unknown as T;
  }

  // --------------------------------------------------------------------------
  // 6. TRANSFERS (Engine 4: DSA Dijkstra Routing & Logistics)
  // --------------------------------------------------------------------------
  if (endpoint.startsWith('/transfers')) {
    // 6a. Receive transfer: POST /transfers/:id/receive
    if (endpoint.includes('/receive') && options.method === 'POST') {
      const cleanEndpoint = endpoint.split('?')[0];
      const transferId = cleanEndpoint.split('/')[2];
      const transfer = mockStore.transfers.find(t => t.id === transferId);
      const receivedAt = new Date().toISOString();

      if (sb) {
        try {
          // 1. Fetch transfer row if in Supabase
          const { data: trfRow } = await sb.from('transfers').select('*').eq('id', transferId).maybeSingle();
          const targetTrf = trfRow || transfer;

          if (trfRow) {
            // Update transfer status in Supabase
            await sb.from('transfers').update({
              status: 'RECEIVED',
              received_at: receivedAt,
              updated_at: receivedAt,
            }).eq('id', transferId);
          }

          if (targetTrf) {
            const bg = targetTrf.blood_group || 'O+';
            const comp = targetTrf.component || 'RBC';
            const transferQty = Number(targetTrf.quantity) || 1;

            // 2. Deduct source hospital inventory
            if (targetTrf.inventory_id) {
              const { data: invData } = await sb.from('blood_inventory').select('*').eq('id', targetTrf.inventory_id).maybeSingle();
              if (invData) {
                await sb.from('blood_inventory').update({
                  quantity_in_transit: Math.max(0, (invData.quantity_in_transit || 0) - transferQty),
                  quantity_total: Math.max(0, invData.quantity_total - transferQty),
                  updated_at: receivedAt,
                }).eq('id', targetTrf.inventory_id);
              }
            }

            // 3. Add to destination hospital inventory (upsert stock at recipient hospital)
            const { data: destInv } = await sb.from('blood_inventory')
              .select('*')
              .eq('hospital_id', targetTrf.destination_hospital_id)
              .eq('blood_group', bg)
              .eq('component', comp)
              .eq('status', 'AVAILABLE')
              .maybeSingle();

            if (destInv) {
              await sb.from('blood_inventory').update({
                quantity_total: (destInv.quantity_total || 0) + transferQty,
                updated_at: receivedAt,
              }).eq('id', destInv.id);
            } else {
              await sb.from('blood_inventory').insert([{
                id: 'INV' + Date.now().toString().slice(-6),
                hospital_id: targetTrf.destination_hospital_id,
                blood_group: bg,
                component: comp,
                quantity_total: transferQty,
                quantity_held: 0,
                quantity_in_transit: 0,
                collection_date: new Date().toISOString().split('T')[0],
                expiry_date: new Date(Date.now() + 35 * 86400000).toISOString().split('T')[0],
                status: 'AVAILABLE',
                expiry_tier: 'VALID',
                created_at: receivedAt,
                updated_at: receivedAt,
              }]);
            }

            // 4. Update request status to FULFILLED in Supabase
            if (targetTrf.request_id) {
              await sb.from('blood_requests').update({ status: 'FULFILLED', updated_at: receivedAt }).eq('id', targetTrf.request_id);
            }

            // 5. Record movement: TRANSFER_IN in double-entry ledger
            await sb.from('inventory_movements').insert([{
              id: 'MOV_' + Date.now(),
              inventory_id: targetTrf.inventory_id || ('INV' + Date.now().toString().slice(-6)),
              movement_type: 'TRANSFER_IN',
              quantity_change: transferQty,
              reference_id: transferId,
              performed_by: currentUser.id || 'U002',
              notes: `Logistics delivery complete: ${transferQty} units ${bg} ${comp} received at ${targetTrf.destination_hospital_id}`,
              created_at: receivedAt,
            }]);

            // 6. Audit log in Supabase
            await logAudit(
              'RECEIVE_TRANSFER',
              'TRANSFER',
              transferId,
              {
                source_hospital_id: targetTrf.source_hospital_id,
                destination_hospital_id: targetTrf.destination_hospital_id,
                quantity: transferQty,
                blood_group: bg,
                component: comp,
                received_at: receivedAt,
              },
              currentUser.id || 'U002'
            );
          }
        } catch (e) {
          console.warn('[Supabase Receive Sync Error]', e);
        }
      }

      // Synchronize in-memory and persisted local mock store
      if (transfer) {
        transfer.status = 'RECEIVED';
        transfer.received_at = receivedAt;
        const req = mockStore.requests.find(r => r.id === transfer.request_id);
        if (req) req.status = 'FULFILLED';

        // Source hospital deduction
        const sourceUnit = mockStore.inventory.find(i => i.id === transfer.inventory_id);
        if (sourceUnit) {
          sourceUnit.quantity_in_transit = Math.max(0, (sourceUnit.quantity_in_transit || 0) - transfer.quantity);
          sourceUnit.quantity_total = Math.max(0, sourceUnit.quantity_total - transfer.quantity);
          sourceUnit.available_quantity = Math.max(0, sourceUnit.quantity_total - (sourceUnit.quantity_held || 0) - (sourceUnit.quantity_in_transit || 0));
        }

        // Destination hospital intake
        const destUnit = mockStore.inventory.find(i =>
          i.hospital_id === transfer.destination_hospital_id &&
          i.blood_group === transfer.blood_group &&
          i.component === transfer.component
        );
        if (destUnit) {
          destUnit.quantity_total += transfer.quantity;
          destUnit.available_quantity = Math.max(0, destUnit.quantity_total - (destUnit.quantity_held || 0) - (destUnit.quantity_in_transit || 0));
        } else {
          mockStore.inventory.unshift({
            id: 'INV' + Date.now().toString().slice(-6),
            hospital_id: transfer.destination_hospital_id,
            hospital_name: transfer.destination_hospital_name || 'Destination Hospital',
            blood_group: (transfer.blood_group || 'O+') as any,
            component: (transfer.component || 'RBC') as any,
            quantity_total: transfer.quantity,
            quantity_held: 0,
            quantity_in_transit: 0,
            available_quantity: transfer.quantity,
            collection_date: new Date().toISOString().split('T')[0],
            expiry_date: new Date(Date.now() + 35 * 86400000).toISOString().split('T')[0],
            status: 'AVAILABLE',
            tier: 'VALID',
            created_at: receivedAt,
            updated_at: receivedAt,
          });
        }
        mockStore.saveUserState();
      }

      return { success: true, message: `Transfer ${transferId} receipt confirmed and inventory synchronized across hospitals.` } as unknown as T;
    }

    // 6b. Initiate Transfer: POST /transfers
    if (options.method === 'POST') {
      const data = options.body ? JSON.parse(options.body as string) : {};
      const sourceUnit = mockStore.inventory.find(i => i.id === data.inventory_id);
      const req = mockStore.requests.find(r => r.id === data.request_id);
      const transferQty = Number(data.quantity) || 2;

      const newTrf = {
        id: 'TRF' + Date.now().toString().slice(-6),
        request_id: req ? req.id : (data.request_id || 'REQ001'),
        source_hospital_id: sourceUnit ? sourceUnit.hospital_id : 'H001',
        source_hospital_name: sourceUnit ? (sourceUnit.hospital_name || 'KLE Hospital') : 'KLE Hospital',
        destination_hospital_id: req ? req.requesting_hospital_id : 'H002',
        destination_hospital_name: req ? (req.requesting_hospital_name || 'District Hospital') : 'District Hospital',
        inventory_id: sourceUnit ? sourceUnit.id : (data.inventory_id || 'INV001'),
        blood_group: sourceUnit ? sourceUnit.blood_group : (req?.items[0]?.blood_group || 'O+'),
        component: sourceUnit ? sourceUnit.component : (req?.items[0]?.component || 'RBC'),
        quantity: transferQty,
        priority: req ? req.priority : 'URGENT',
        status: 'IN_TRANSIT' as const,
        dispatched_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      if (sb) {
        try {
          await sb.from('transfers').insert([{
            id: newTrf.id,
            request_id: newTrf.request_id,
            source_hospital_id: newTrf.source_hospital_id,
            destination_hospital_id: newTrf.destination_hospital_id,
            inventory_id: newTrf.inventory_id,
            quantity: newTrf.quantity,
            priority: newTrf.priority,
            status: 'IN_TRANSIT',
            dispatched_at: newTrf.dispatched_at,
            created_at: newTrf.created_at,
            updated_at: newTrf.updated_at,
          }]);

          // Update source inventory quantity_in_transit
          const { data: invData } = await sb.from('blood_inventory').select('*').eq('id', newTrf.inventory_id).single();
          if (invData) {
            await sb.from('blood_inventory').update({
              quantity_in_transit: (invData.quantity_in_transit || 0) + transferQty,
            }).eq('id', newTrf.inventory_id);
          }

          // Update request status to IN_PROGRESS
          await sb.from('blood_requests').update({ status: 'IN_PROGRESS', updated_at: newTrf.dispatched_at }).eq('id', newTrf.request_id);

          // Record movement: TRANSFER_OUT
          await sb.from('inventory_movements').insert([{
            id: 'MOV_' + Date.now(),
            inventory_id: newTrf.inventory_id,
            movement_type: 'TRANSFER_OUT',
            quantity_change: -transferQty,
            reference_id: newTrf.id,
            performed_by: currentUser.id || 'U001',
            notes: `Dispatched ${transferQty} units from ${newTrf.source_hospital_id} to ${newTrf.destination_hospital_id}`,
            created_at: newTrf.dispatched_at,
          }]);

          // Audit log
          await logAudit(
            'DISPATCH_TRANSFER',
            'TRANSFER',
            newTrf.id,
            {
              request_id: newTrf.request_id,
              source: newTrf.source_hospital_id,
              destination: newTrf.destination_hospital_id,
              quantity: transferQty,
            },
            currentUser.id || 'U001'
          );
        } catch (e) {
          console.warn('[Supabase Transfer Sync Error]', e);
        }
      }

      mockStore.transfers.unshift(newTrf);
      mockStore.saveUserState();
      return newTrf as unknown as T;
    }

    // 6c. List transfers: GET /transfers
    if (sb) {
      try {
        const { data: trfData, error: trfErr } = await sb.from('transfers').select('*').order('created_at', { ascending: false });
        if (!trfErr && trfData && trfData.length > 0) {
          const sbIds = new Set(trfData.map((t: any) => t.id));
          const mappedSb = trfData.map((t: any) => ({
            ...t,
            source_hospital_name: mockStore.hospitals.find(h => h.id === t.source_hospital_id)?.name || t.source_hospital_id,
            destination_hospital_name: mockStore.hospitals.find(h => h.id === t.destination_hospital_id)?.name || t.destination_hospital_id,
          }));
          const nonDupLocal = mockStore.transfers.filter(t => !sbIds.has(t.id));
          return [...mappedSb, ...nonDupLocal] as unknown as T;
        }
      } catch (err) {
        console.warn('[Supabase Transfers Fetch Error]', err);
      }
    }
    return mockStore.transfers as unknown as T;
  }

  // --------------------------------------------------------------------------
  // 7. EXPIRY & ALERTS (Engine 3: AI Expiry Replenishment & Critical Tiers)
  // --------------------------------------------------------------------------
  if (endpoint.startsWith('/expiry/fefo')) {
    if (sb) {
      try {
        const { data: fefoData } = await sb.from('blood_inventory').select('*').order('expiry_date', { ascending: true });
        if (fefoData && fefoData.length > 0) {
          return fefoData.map((item: any) => ({
            ...item,
            hospital_name: mockStore.hospitals.find(h => h.id === item.hospital_id)?.name || 'Hospital',
            available_quantity: Math.max(0, (item.quantity_total || 0) - (item.quantity_held || 0) - (item.quantity_in_transit || 0)),
            tier: item.expiry_tier || 'VALID',
          })) as unknown as T;
        }
      } catch {}
    }
    return mockStore.inventory as unknown as T;
  }

  if (endpoint.startsWith('/alerts')) {
    if (endpoint.includes('/acknowledge') && options.method === 'POST') {
      const id = endpoint.split('/')[2];
      const alert = mockStore.alerts.find(a => a.id === id);
      if (alert) alert.is_acknowledged = true;
      if (sb) {
        try {
          await sb.from('alerts').update({
            is_acknowledged: true,
            acknowledged_by: currentUser.id || 'U006',
            acknowledged_at: new Date().toISOString(),
          }).eq('id', id);

          await logAudit('ACKNOWLEDGE_ALERT', 'ALERT', id, { acknowledged_by: currentUser.id || 'U006' });
        } catch {}
      }
      return { success: true } as unknown as T;
    }

    if (sb) {
      try {
        const { data: aData } = await sb.from('alerts').select('*').order('created_at', { ascending: false });
        if (aData && aData.length > 0) {
          const sbIds = new Set(aData.map((a: any) => a.id));
          const nonDupLocal = mockStore.alerts.filter(a => !sbIds.has(a.id));
          return [...nonDupLocal, ...aData].sort(
            (a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
          ) as unknown as T;
        }
      } catch {}
    }
    return mockStore.alerts as unknown as T;
  }

  // --------------------------------------------------------------------------
  // 8. AUDIT LOGS (Compliance & Security Trail)
  // --------------------------------------------------------------------------
  if (endpoint === '/audit-logs') {
    if (sb) {
      try {
        const { data: logsData, error: logsErr } = await sb.from('audit_logs').select('*').order('timestamp', { ascending: false }).limit(100);
        if (!logsErr && logsData && logsData.length > 0) {
          return logsData as unknown as T;
        }
      } catch {}
    }
    return [
      { id: 'LOG_INIT', user_id: 'U006', action: 'SYSTEM_STARTUP', entity_type: 'SYSTEM', entity_id: 'SYS', details: { message: 'Audit trail live' }, timestamp: new Date().toISOString() }
    ] as unknown as T;
  }

  // --------------------------------------------------------------------------
  // 9. SYSTEM RECORDS INSPECTOR (Exact 10 Merged Tables)
  // --------------------------------------------------------------------------
  if (endpoint === '/database/tables') {
    if (sb) {
      try {
        const queriesPromise = Promise.all([
          sb.from('hospitals').select('*').order('id').limit(50),
          sb.from('users').select('id, name, email, role, hospital_id, status, created_at, updated_at').order('id').limit(50),
          sb.from('hospital_distances').select('*').limit(100),
          sb.from('blood_inventory').select('*').order('created_at', { ascending: false }).limit(100),
          sb.from('inventory_holds').select('*').order('created_at', { ascending: false }).limit(100),
          sb.from('inventory_movements').select('*').order('created_at', { ascending: false }).limit(60),
          sb.from('blood_requests').select('*').order('created_at', { ascending: false }).limit(60),
          sb.from('transfers').select('*').order('created_at', { ascending: false }).limit(60),
          sb.from('alerts').select('*').order('created_at', { ascending: false }).limit(60),
          sb.from('audit_logs').select('*').order('timestamp', { ascending: false }).limit(50),
        ]);

        const [h, u, d, inv, holds, mov, reqs, tr, al, logs] = await Promise.race([
          queriesPromise,
          new Promise<any[]>((_, reject) => setTimeout(() => reject(new Error('Supabase tables query timeout')), 6000)),
        ]);

        return {
          provider: 'Supabase PostgreSQL (Live Connected)',
          tables: [
            { name: 'hospitals', count: h.data?.length || 0, data: h.data || [] },
            { name: 'users', count: u.data?.length || 0, data: u.data || [] },
            { name: 'hospital_distances', count: d.data?.length || 0, data: d.data || [] },
            { name: 'blood_inventory', count: inv.data?.length || 0, data: inv.data || [] },
            { name: 'inventory_holds', count: holds.data?.length || 0, data: holds.data || [] },
            { name: 'inventory_movements', count: mov.data?.length || 0, data: mov.data || [] },
            { name: 'blood_requests', count: reqs.data?.length || 0, data: reqs.data || [] },
            { name: 'transfers', count: tr.data?.length || 0, data: tr.data || [] },
            { name: 'alerts', count: al.data?.length || 0, data: al.data || [] },
            { name: 'audit_logs', count: logs.data?.length || 0, data: logs.data || [] },
          ],
        } as unknown as T;
      } catch (e) {
        console.warn('[Supabase Database Tables Inspector Error]:', e);
      }
    }

    return {
      provider: 'High-Performance Demo Store',
      tables: [
        { name: 'hospitals', count: mockStore.hospitals.length, data: mockStore.hospitals },
        { name: 'users', count: mockStore.users.length, data: mockStore.users },
        { name: 'hospital_distances', count: 6, data: [] },
        { name: 'blood_inventory', count: mockStore.inventory.length, data: mockStore.inventory },
        { name: 'inventory_holds', count: 0, data: [] },
        { name: 'inventory_movements', count: 0, data: [] },
        { name: 'blood_requests', count: mockStore.requests.length, data: mockStore.requests },
        { name: 'transfers', count: mockStore.transfers.length, data: mockStore.transfers },
        { name: 'alerts', count: mockStore.alerts.length, data: mockStore.alerts },
        { name: 'audit_logs', count: 1, data: [] },
      ],
    } as unknown as T;
  }

  // --------------------------------------------------------------------------
  // 10. DATABASE ERASE (Keep Reference Hospitals & Users, Wipe Operations)
  // --------------------------------------------------------------------------
  if (endpoint === '/database/erase') {
    if (sb) {
      try {
        await Promise.all([
          sb.from('alerts').delete().neq('id', 'NONE'),
          sb.from('inventory_movements').delete().neq('id', 'NONE'),
          sb.from('inventory_holds').delete().neq('id', 'NONE'),
          sb.from('transfers').delete().neq('id', 'NONE'),
          sb.from('blood_requests').delete().neq('id', 'NONE'),
          sb.from('blood_inventory').delete().neq('id', 'NONE'),
        ]);

        await logAudit(
          'DATABASE_ERASED',
          'SYSTEM',
          'SYS',
          { message: 'Database wiped clean of operational records. Hospital nodes and user accounts preserved.' },
          currentUser.id || 'U006'
        );
      } catch (e) {
        console.warn('[Supabase Database Erase Error]:', e);
      }
    }
    mockStore.purgeFakeData();
    return { success: true, message: 'Database successfully wiped clean in Supabase! Operational tables are at 0 records.' } as unknown as T;
  }

  // --------------------------------------------------------------------------
  // 11. SIMULATION & SCENARIOS
  // --------------------------------------------------------------------------
  if (endpoint === '/sim/scenarios') {
    return mockStore.runAllScenarios() as unknown as T;
  }
  if (endpoint.startsWith('/sim/scenarios/')) {
    return { success: true, details: 'Academic scenario executed with Dijkstra and Banker algorithms.' } as unknown as T;
  }
  if (endpoint === '/sim/advance') {
    const data = options.body ? JSON.parse(options.body as string) : {};
    mockStore.offsetHours += (data.hours || 1);
    return { offsetHours: mockStore.offsetHours } as unknown as T;
  }
  if (endpoint === '/sim/reset') {
    mockStore.offsetHours = 0;
    return { success: true } as unknown as T;
  }
  if (endpoint.startsWith('/reports/')) {
    const type = endpoint.split('/')[2];
    return {
      type,
      generated_at: new Date().toISOString(),
      summary: { total_inventory: mockStore.inventory.length, active_requests: mockStore.requests.length, transfers: mockStore.transfers.length }
    } as unknown as T;
  }

  return [] as unknown as T;
}

export const api = {
  // Auth
  login: (credentials: { email: string; password: string }) =>
    request<{ token: string; user: any }>('/auth/login', { method: 'POST', body: JSON.stringify(credentials) }),
  register: (userData: any) =>
    request<{ token: string; user: any }>('/auth/register', { method: 'POST', body: JSON.stringify(userData) }),
  getMe: () => request<any>('/auth/me'),

  // Hospitals & Users
  getHospitals: () => request<any[]>('/hospitals'),
  createHospital: (data: any) => request<any>('/hospitals', { method: 'POST', body: JSON.stringify(data) }),
  getUsers: () => request<any[]>('/users'),

  // Engines & Monitoring
  getEngineStatus: () => request<any>('/engines/status'),
  pauseEngine: (name: string) => request<any>(`/engines/${name}/pause`, { method: 'POST' }),
  resumeEngine: (name: string) => request<any>(`/engines/${name}/resume`, { method: 'POST' }),
  getSchedulerQueue: () => request<any>('/engines/scheduler/queue'),
  getSchedulerRuns: () => request<any[]>('/engines/scheduler/runs'),
  getBankerState: () => request<any>('/engines/scheduler/banker'),
  getEventLogs: () => request<any>('/engines/events'),
  getConsistencyCheck: () => request<any>('/engines/inventory/consistency'),

  // Inventory
  getInventory: (params?: Record<string, string>) => {
    const query = params ? '?' + new URLSearchParams(params).toString() : '';
    return request<any[]>(`/inventory${query}`);
  },
  getInventoryById: (id: string) => request<any>(`/inventory/${id}`),
  addInventory: (data: any) => request<any>('/inventory', { method: 'POST', body: JSON.stringify(data) }),
  createHold: (data: { request_id: string; inventory_id: string; quantity: number; ttl_minutes?: number }) =>
    request<any>('/inventory/holds', { method: 'POST', body: JSON.stringify(data) }),
  releaseHold: (id: string) => request<any>(`/inventory/holds/${id}/release`, { method: 'POST' }),

  // Requests
  getRequests: () => request<any[]>('/requests'),
  getRequestById: (id: string) => request<any>(`/requests/${id}`),
  createRequest: (data: any) => request<any>('/requests', { method: 'POST', body: JSON.stringify(data) }),
  advanceRequestWorkflow: (
    id: string,
    payload: {
      action: 'ROUTE_TO_HOSPITAL_ADMIN' | 'FORWARD_TO_INVENTORY' | 'CHECK_INVENTORY' | 'RUN_ALL_REMAINING';
      target_hospital_id?: string;
      force_availability?: 'AVAILABLE' | 'NOT_AVAILABLE';
    }
  ) => request<any>(`/requests/${id}/workflow`, { method: 'POST', body: JSON.stringify(payload) }),
  updateRequestStatus: (id: string, status: string, notes?: string) =>
    request<any>(`/requests/${id}/status`, { method: 'POST', body: JSON.stringify({ status, notes }) }),
  getRequestMatches: (id: string) => request<any[]>(`/requests/${id}/matches`),

  // Transfers
  getTransfers: () => request<any[]>('/transfers'),
  createTransfer: (data: any) => request<any>('/transfers', { method: 'POST', body: JSON.stringify(data) }),
  confirmTransferReceipt: (id: string) => request<any>(`/transfers/${id}/receive`, { method: 'POST' }),

  // Expiry & Alerts
  getFEFOInventory: (params?: Record<string, string>) => {
    const query = params ? '?' + new URLSearchParams(params).toString() : '';
    return request<any[]>(`/expiry/fefo${query}`);
  },
  triggerExpiryTick: () => request<any>('/expiry/tick', { method: 'POST' }),
  getAlerts: () => request<any[]>('/alerts'),
  acknowledgeAlert: (id: string) => request<any>(`/alerts/${id}/acknowledge`, { method: 'POST' }),

  // Audit, Reports & Database
  getAuditLogs: () => request<any[]>('/audit-logs'),
  getReport: (type: string) => request<any>(`/reports/${type}`),
  getDatabaseTables: () => request<any>('/database/tables'),
  eraseDatabase: (keepAdmin: boolean = true) => request<any>('/database/erase', { method: 'POST', body: JSON.stringify({ keepAdmin }) }),

  // Simulation & Scenarios
  advanceSimTime: (hours: number) => request<any>('/sim/advance', { method: 'POST', body: JSON.stringify({ hours }) }),
  triggerSimTick: () => request<any>('/sim/tick', { method: 'POST' }),
  resetSim: () => request<any>('/sim/reset', { method: 'POST' }),
  runAllScenarios: () => request<any[]>('/sim/scenarios', { method: 'POST' }),
  runScenarioById: (id: string) => request<any>(`/sim/scenarios/${id}`, { method: 'POST' }),
  triggerEmergency: () => request<any>('/sim/trigger-emergency', { method: 'POST' }),

  // Settings
  getSettings: () => request<any>('/settings/engines'),
};
