export const paymentMethods = ['CASH', 'CARD', 'TRANSFER', 'EWALLET'] as const;

export type Method = typeof paymentMethods[number];

export const methodLabels: Record<Method, string> = { CASH: 'Tiền mặt', CARD: 'Thẻ', TRANSFER: 'Chuyển khoản', EWALLET: 'Ví điện tử' };

const statusLabels = {
  OPEN: 'Mới lập', REVIEW: 'Chờ thu', PARTIALLY_PAID: 'Đã thu một phần', PAID: 'Đã thu đủ', VOIDED: 'Đã hủy',
  PENDING: 'Chờ xác nhận', SUCCEEDED: 'Thành công', FAILED: 'Thất bại', CANCELLED: 'Đã hủy'
};

export function statusLabel(status: string) {
  return Object.entries(statusLabels).find(([key]) => key === status)?.[1] ?? status;
}

export const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });

export type Policy = { taxBps: number; serviceBps: number; cashierDiscountLimit: number };

export type Line = { id: string; name: string; quantity: number; unitPrice: number };

export type Part = { number: number; amount: number; lineIds: string[] };

export type BillingBill = {
  id: string; status: string; sessionId: string;
  snapshot: { lines: Line[]; subtotal: number; service: number; tax: number; discount: number; total: number;
    pendingDiscount?: { amount: number; reason: string } };
  parts: Part[];
  payments: Array<{ id: string; partNumber: number; amount: number; method: Method; reference?: string; status: string }>;
  refunds: Array<{ id: string; paymentId: string; amount: number; status: string; reference?: string }>;
};

export type BillingWorkspace = {
  day: string; sessions: Array<{ id: string; label: string; billId: string | null; status: string | null }>;
  recent: Array<{ id: string; label: string; status: string }>;
  shifts: Array<{ id: string; label: string }>;
  policy: Policy;
};

export type Reconciliation = {
  day: string; shiftId?: string; unpaid: number; unbilled: number; voided: number; refunded: number; pending: number;
  totals: Array<{ method: Method; collected: number; refunded: number; expected: number }>;
  close: { closed_at: string; snapshot: { differences: Array<{ method: Method; observed: number; difference: number }>; reason?: string } } | null;
};

export type Receipt = { id: string; issuedAt: string; snapshot: {
  billId: string; lines: Line[]; discount: number; service: number; tax: number; total: number;
  payments: Array<{ method: Method; amount: number }>;
} };

export type BillingBody =
  | { policy: Policy }
  | { amount: number; reason: string }
  | { reason: string }
  | { method: Method; amount: number; partNumber: number; reference?: string }
  | { mode: string; entries: Array<{ amount?: number; guests?: number; lineIds?: string[] }> }
  | { day: string; shiftId?: string; observed: Record<Method, number>; reason?: string };
