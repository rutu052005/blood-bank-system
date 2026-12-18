import { Alert, BloodRequest, User, UserRole, WorkflowHistoryEntry, WorkflowStage } from '../types/index.js';

const AUTOPILOT_STORAGE_KEY = 'bloodbank_workflow_autopilot';

/**
 * Returns whether full end-to-end automated routing & inventory verification is enabled.
 * Defaults to true so Request -> Admin -> Hospital Admin -> Inventory Manager -> Request Manager runs automatically.
 */
export function getWorkflowAutoPilot(): boolean {
  if (typeof window === 'undefined') return true;
  const saved = localStorage.getItem(AUTOPILOT_STORAGE_KEY);
  return saved === null ? true : saved === 'true';
}

export function setWorkflowAutoPilot(enabled: boolean): void {
  if (typeof window !== 'undefined') {
    localStorage.setItem(AUTOPILOT_STORAGE_KEY, String(enabled));
    window.dispatchEvent(new CustomEvent('workflow-autopilot-changed', { detail: { enabled } }));
  }
}

/**
 * Extract target UserRole from alert channel (`ROLE:<ROLE>`) or workflow alert type.
 */
export function getAlertTargetRole(alert: Alert): UserRole | 'ALL' {
  if (alert.channel && alert.channel.startsWith('ROLE:')) {
    return alert.channel.replace('ROLE:', '') as UserRole;
  }
  switch (alert.type) {
    case 'WF_TO_SYSTEM_ADMIN':
    case 'WF_ESCALATION_UNAVAILABLE':
      return 'SYSTEM_ADMIN';
    case 'WF_TO_HOSPITAL_ADMIN':
      return 'HOSPITAL_ADMIN';
    case 'WF_TO_INVENTORY_MANAGER':
      return 'INVENTORY_MANAGER';
    case 'WF_RESULT_AVAILABLE':
    case 'WF_RESULT_UNAVAILABLE':
      return 'REQUEST_MANAGER';
    default:
      return 'ALL';
  }
}

export function isWorkflowAlert(alert: Alert): boolean {
  return alert.type?.startsWith('WF_') || Boolean(alert.channel?.startsWith('ROLE:'));
}

/**
 * Determines whether a specific alert is addressed to the currently logged-in user
 * based on their role and assigned hospital_id.
 */
export function isAlertForCurrentUser(alert: Alert, user: User | null): boolean {
  if (!user) return false;
  const targetRole = getAlertTargetRole(alert);

  // System Admin sees global network & admin-targeted notifications
  if (user.role === 'SYSTEM_ADMIN') {
    return targetRole === 'SYSTEM_ADMIN' || targetRole === 'ALL';
  }

  // Targeted role workflow alerts must match role AND hospital (if hospital_id is set on alert)
  if (targetRole !== 'ALL') {
    if (targetRole !== user.role) return false;
    if (alert.hospital_id && user.hospital_id) {
      return alert.hospital_id === user.hospital_id;
    }
    return true;
  }

  // Non-workflow hospital alerts (e.g., expiry warnings) match user's hospital
  if (alert.hospital_id && user.hospital_id) {
    return alert.hospital_id === user.hospital_id;
  }
  return true;
}

export function getRoleDisplayLabel(role: UserRole | 'SYSTEM' | 'ALL'): string {
  switch (role) {
    case 'SYSTEM_ADMIN':
      return 'Central System Admin';
    case 'HOSPITAL_ADMIN':
      return 'Hospital Admin';
    case 'INVENTORY_MANAGER':
      return 'Inventory Manager';
    case 'REQUEST_MANAGER':
      return 'Request Manager';
    case 'SYSTEM':
      return 'Automated Orchestrator';
    default:
      return 'All Network Staff';
  }
}

export function getWorkflowHistory(request: BloodRequest | null | undefined): WorkflowHistoryEntry[] {
  if (!request || !Array.isArray(request.status_history)) return [];
  return request.status_history.filter(
    (entry: any): entry is WorkflowHistoryEntry =>
      entry && typeof entry === 'object' && 'stage' in entry && 'step' in entry
  );
}

export function getLatestWorkflowStage(request: BloodRequest | null | undefined): WorkflowStage {
  const history = getWorkflowHistory(request);
  if (history.length > 0) {
    return history[history.length - 1].stage;
  }
  if (!request) return 'PENDING_ADMIN_ROUTING';
  if (request.status === 'FULFILLED' || request.status === 'IN_PROGRESS' || request.status === 'MATCHED' || request.status === 'APPROVED') {
    return 'CONFIRMED_AVAILABLE';
  }
  if (request.status === 'RETURNED_FOR_REVIEW' || request.status === 'REJECTED') {
    return 'UNAVAILABLE_AT_HOSPITAL';
  }
  return 'PENDING_ADMIN_ROUTING';
}

export function getWorkflowStageMeta(stage: WorkflowStage): { label: string; colorClass: string } {
  switch (stage) {
    case 'PENDING_ADMIN_ROUTING':
      return {
        label: 'Step 1: Waiting Central Admin',
        colorClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
      };
    case 'SENT_TO_HOSPITAL_ADMIN':
      return {
        label: 'Step 2: Sent to Hospital Admin',
        colorClass: 'bg-purple-500/20 text-purple-300 border-purple-500/40',
      };
    case 'PENDING_INVENTORY_CHECK':
      return {
        label: 'Step 3: Checking Inventory',
        colorClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
      };
    case 'CONFIRMED_AVAILABLE':
      return {
        label: 'Available & Confirmed',
        colorClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
      };
    case 'UNAVAILABLE_AT_HOSPITAL':
      return {
        label: 'Not Available',
        colorClass: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
      };
  }
}
