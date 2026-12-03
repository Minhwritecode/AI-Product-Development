export const incidentCategories = ['RUSH', 'WRONG_ITEM', 'SPILL_BREAKAGE', 'SPOILAGE', 'REPORTED_UNAUTHORIZED_USE', 'OTHER'] as const;

export type IncidentCategory = typeof incidentCategories[number];

export type StockDayCommand =
  | { action: 'record-opening'; ingredientId: string; quantity: number; expectedDemand?: number; reorderPoint?: number }
  | { action: 'report-incident'; ingredientId: string; category: IncidentCategory; quantity?: number; note: string }
  | { action: 'record-closing'; ingredientId: string; quantity: number };

export type StockDay = {
  business_date: string;
  local_date: string;
  timezone: string;
  locked: boolean;
};

export const incidentLabels: Record<IncidentCategory, string> = {
  RUSH: 'Nhu cầu vượt dự kiến',
  WRONG_ITEM: 'Gọi hoặc làm nhầm món',
  SPILL_BREAKAGE: 'Đổ, vỡ',
  SPOILAGE: 'Hư hỏng',
  REPORTED_UNAUTHORIZED_USE: 'Sử dụng ngoài quy trình được báo cáo',
  OTHER: 'Sự cố khác'
};
