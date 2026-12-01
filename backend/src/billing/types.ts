import type { Actor } from '../platform/types.js';
import type { BillSnapshot, Method, Policy } from './domain.js';

export type Bill = {
  id: string; branch_id: string; session_id: string; status: 'OPEN' | 'REVIEW' | 'PARTIALLY_PAID' | 'PAID' | 'VOIDED';
  snapshot: BillSnapshot; business_date: string; shift_id: string | null;
};

export type Payment = {
  id: string; bill_id: string; part_number: number; branch_id: string; amount: string;
  method: Method; status: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED'; provider_ref: string | null;
};

export type Observed = { CASH: number; CARD: number; TRANSFER: number; EWALLET: number };

export type Command =
  | { action: 'create' | 'review' | 'approve-discount' }
  | { action: 'policy'; policy: Policy }
  | { action: 'discount'; amount: number; reason: string }
  | { action: 'void'; reason: string }
  | { action: 'cancel'; reason: string }
  | { action: 'split'; mode: 'ITEM' | 'GUEST' | 'EQUAL' | 'CUSTOM'; entries: Array<{ amount?: number; lineIds?: string[]; guests?: number }> }
  | { action: 'pay'; method: Method; amount: number; partNumber: number; reference?: string }
  | { action: 'refund'; amount: number; reason: string }
  | { action: 'close'; day: string; shiftId?: string; observed: Observed; reason?: string };

export type Target = { kind: 'branch' | 'session' | 'bill' | 'payment'; id: string };

export type ProviderEvent = { eventId: string; resource: 'payment' | 'refund'; reference: string; amount: number; state: 'SUCCEEDED' | 'FAILED' | 'CANCELLED'; timestamp: number };

export type BillingRepository = {
  workspace(actor: Actor, branchId: string): Promise<object>;
  bill(actor: Actor, billId: string): Promise<object>;
  receipt(actor: Actor, billId: string): Promise<object>;
  reconciliation(actor: Actor, branchId: string, day: string, shiftId?: string): Promise<object>;
  execute(actor: Actor, target: Target, command: Command, key: string, requestId: string): Promise<object>;
  settle(event: ProviderEvent, requestId: string): Promise<object>;
};
