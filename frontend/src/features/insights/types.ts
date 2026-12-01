export type OperationalReport = {
  branchId: string; shiftId?: string; day: string; timezone: string; asOf: string; freshness: 'LIVE';
  service: { occupied: number; tables: number; visits: number; turnover_minutes: number | null;
    reservations: number; no_shows: number; queue_entries: number; queue_left: number; tickets: number;
    delayed: number; average_ready_minutes: number | null; average_served_minutes: number | null };
  stations: Array<{ station: string; tickets: number; delayed: number; readyMinutes: number | null }>;
  operations: { overdueTasks: number; failedNotifications: number };
  payments: Array<{ method: string; collected: string; refunded: string }>;
  financial: { unpaid: number; voided: number; discount: string };
  bills: Array<{ id: string; status: string; label: string; total: string; discount: string; shiftId: string | null }>;
  shifts: Array<{ id: string; label: string }>;
  theory: { mapped: number; unmapped: number; status: 'INCOMPLETE' | 'AVAILABLE' | 'NO_SERVED_SALES';
    ingredients: Array<{ ingredient: string; name: string; unit: string; quantity: string; sourceLines: number }>;
    missing: Array<{ orderId: string; lineId: string; name: string }> };
  inventory: { balances: number; countLines: number; incompleteCounts: number; wastageValue: string; counts: Array<{ countId: string; ingredient: string; unit: string; actual: string; variance: string | null }> };
  sources: { service: string; money: string; usage: string; inventory: string };
};

export type PosSale = { source: string; eventKey: string; externalItemCode: string; soldAt: string; quantity: number };

export type PosReview = { id: string; external_item_code: string; event_key: string; quantity: number;
  status: 'QUARANTINED' | 'READY_FOR_REVIEW'; issue: string | null; matched_recipe_version_id: string | null };

export type RecipeSuggestion = { suggestions: Array<{ ingredientId: string | null; ingredientName: string | null;
  quantity: number; unit: string | null; confidence: number }>; warnings: string[]; requiresApproval: true; mode: 'LOCAL_RULES' };

export type Copilot = { answer: string; source: string; asOf: string; mode: 'LOCAL_RULES'; limitations: string[] };

export type Topic = 'SERVICE' | 'REVENUE' | 'USAGE';
