import type { Recurrence } from "@/lib/utils/recurrence";

export type { Recurrence };

export type RunwayStatus = "green" | "yellow" | "orange" | "red";

export interface Category {
  id: string;
  user_id: string | null; // null = preset/global category
  name: string;
  color: string;
  icon: string;
  is_preset: boolean;
  created_at: string;
}

export interface RunwayInfo {
  months_remaining: number;
  status: RunwayStatus;
  label: string;
  monthly_budget_limit: number;
  monthly_avg_spend: number;
}
