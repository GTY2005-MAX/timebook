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
