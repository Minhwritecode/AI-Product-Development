import { assert } from '../platform/errors.js';

export type BillLine = { id: string; name: string; quantity: number; unitPrice: number };

export type Policy = { taxBps: number; serviceBps: number; cashierDiscountLimit: number };

export type BillSnapshot = {
  lines: BillLine[];
  policy: Policy;
  discount: number;
  pendingDiscount?: { amount: number; reason: string; requestedBy: string };
  subtotal: number;
  service: number;
  tax: number;
  total: number;
};

export type Part = { number: number; amount: number; lineIds: string[] };

export const methods = ['CASH', 'CARD', 'TRANSFER', 'EWALLET'] as const;

export type Method = typeof methods[number];

export function money(value: string | number | bigint): number {
  const amount = Number(value);
  assert(Number.isSafeInteger(amount) && amount >= 0, 'INVALID_AMOUNT', 'Số tiền VND phải là số nguyên hợp lệ', 422);

  return amount;
}

function percentage(value: number, bps: number) {
  return money((BigInt(value) * BigInt(bps) + 5000n) / 10000n);
}

export function calculateBill(lines: BillLine[], policy: Policy, discount = 0): BillSnapshot {
  const subtotal = money(lines.reduce((sum, line) => sum + BigInt(line.quantity) * BigInt(line.unitPrice), 0n));
  assert(discount <= subtotal, 'INVALID_AMOUNT', 'Giảm giá vượt tiền món', 422);
  const base = subtotal - discount;
  const service = percentage(base, policy.serviceBps);
  const tax = percentage(money(BigInt(base) + BigInt(service)), policy.taxBps);

  return { lines, policy, discount, subtotal, service, tax, total: money(BigInt(base) + BigInt(service) + BigInt(tax)) };
}

export function allocateBill(snapshot: BillSnapshot, mode: 'ITEM' | 'GUEST' | 'EQUAL' | 'CUSTOM', entries: Array<{ amount?: number; lineIds?: string[]; guests?: number }>): Part[] {
  assert(entries.length >= 2 && entries.length <= 30, 'INVALID_SPLIT', 'Cần từ 2 đến 30 phần thanh toán', 422);
  let weights: bigint[];

  if (mode === 'ITEM') {
    const lines = new Map(snapshot.lines.map((line) => [line.id, line]));
    weights = entries.map(({ lineIds }) => {
      assert(lineIds?.length, 'INVALID_SPLIT', 'Mỗi phần cần có món', 422);

      return lineIds.reduce((sum, id) => {
        const line = lines.get(id);
        assert(line, 'INVALID_SPLIT', 'Món không thuộc bill hoặc đã được phân bổ', 422);
        lines.delete(id);

        return sum + BigInt(line.quantity) * BigInt(line.unitPrice);
      }, 0n);
    });
    assert(lines.size === 0, 'INVALID_SPLIT', 'Cần phân bổ đủ các món', 422);
  } else if (mode === 'CUSTOM') {
    weights = entries.map((entry) => BigInt(money(entry.amount ?? 0)));
    assert(weights.reduce((total, amount) => total + amount, 0n) === BigInt(snapshot.total), 'INVALID_SPLIT', 'Tổng các phần phải bằng tổng bill', 422);
  } else {
    weights = entries.map((entry) => BigInt(mode === 'EQUAL' ? 1 : money(entry.guests ?? 0)));
    assert(weights.every((weight) => weight > 0n), 'INVALID_SPLIT', 'Mỗi phần cần ít nhất một khách', 422);
  }

  const denominator = weights.reduce((sum, weight) => sum + weight, 0n);
  assert(denominator > 0n && snapshot.total > 0, 'INVALID_SPLIT', 'Bill không có số tiền để chia', 422);
  let cumulative = 0n;
  let allocated = 0n;

  return weights.map((weight, index) => {
    cumulative += weight;
    const next = BigInt(snapshot.total) * cumulative / denominator;
    const amount = money(next - allocated);
    allocated = next;

    return { number: index + 1, amount, lineIds: mode === 'ITEM' ? entries[index].lineIds ?? [] : [] };
  });
}
