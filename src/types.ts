export interface TimeRecord {
  id: string;
  startTime: string;
  endTime: string;
  activity: string;
  detail: string;
  durationMinutes: number;
  createdAt: string;
}

export interface Habit {
  id: string;
  name: string;
  detail: string;
  createdAt: string;
}

export interface PlanItem {
  id: string;
  startTime: string;
  endTime: string;
  activity: string;
  detail: string;
}

export interface DailyPlan {
  date: string;
  items: PlanItem[];
  updatedAt: string;
}
