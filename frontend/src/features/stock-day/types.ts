export const incidentLabels = {
  RUSH: 'Nhu cầu vượt dự kiến',
  WRONG_ITEM: 'Gọi hoặc làm nhầm món',
  SPILL_BREAKAGE: 'Đổ, vỡ',
  SPOILAGE: 'Hư hỏng',
  REPORTED_UNAUTHORIZED_USE: 'Sử dụng ngoài quy trình được báo cáo',
  OTHER: 'Sự cố khác'
} as const;

export type IncidentCategory = keyof typeof incidentLabels;

export type StockDayItem = {
  ingredientId: string; ingredient: string; unit: string; opening: string | null; openedAt: string | null;
  expectedDemand: string | null; forecastDays: number; reorderPoint: string | null; closing: string | null; closedAt: string | null;
  servedUsage: string | null; movement: string | null; recordedWaste: string | null; remaining: string | null;
  unexplained: string | null; suggestedQuantity: string | null;
  risk: 'ABOVE_FORECAST' | 'AT_OR_BELOW_REORDER' | null;
};

export type StockDayReport = {
  branchId: string; businessDate: string; localDate: string; timezone: string; asOf: string; locked: boolean; canReplenish: boolean;
  items: StockDayItem[];
  incidents: Array<{ id: string; ingredientId: string; category: IncidentCategory; status: string; reportedAt: string; quantity: string | null; note: string }>;
  locations: Array<{ id: string; kind: 'BRANCH' | 'WAREHOUSE'; label: string }>;
};

export type StockDayCommand =
  | { action: 'record-opening'; date: string; ingredientId: string; quantity: number; expectedDemand?: number; reorderPoint?: number }
  | { action: 'record-closing'; date: string; ingredientId: string; quantity: number }
  | { action: 'report-incident'; date: string; ingredientId: string; category: IncidentCategory; note: string; quantity?: number };
