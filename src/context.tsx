import { createContext, useContext } from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import type { Habit, TimeRecord } from './types';

interface TimebookContextValue {
  records: TimeRecord[];
  setRecords: Dispatch<SetStateAction<TimeRecord[]>>;
  habits: Habit[];
  setHabits: Dispatch<SetStateAction<Habit[]>>;
}

const TimebookContext = createContext<TimebookContextValue | null>(null);

interface TimebookProviderProps {
  value: TimebookContextValue;
  children: ReactNode;
}

export function TimebookProvider({
  value,
  children,
}: TimebookProviderProps) {
  return (
    <TimebookContext.Provider value={value}>
      {children}
    </TimebookContext.Provider>
  );
}

export function useTimebook(): TimebookContextValue {
  const context = useContext(TimebookContext);
  if (!context) {
    throw new Error('useTimebook 必须在 TimebookProvider 内使用');
  }

  return context;
}
