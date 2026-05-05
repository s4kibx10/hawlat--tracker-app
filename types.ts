
export type TransactionType = 'GIVEN' | 'RECEIVED';
export type TransactionStatus = 'PENDING' | 'COMPLETED';

export interface Transaction {
  id: string;
  personId: string;
  amount: number;
  type: TransactionType;
  purpose: string;
  date: string;
  returnDate?: string;
  status: TransactionStatus;
  reminderCount: number;
  lastAcknowledgedDate?: string;
}

export interface Person {
  id: string;
  name: string;
  relation: string;
  phone?: string;
  image?: string;
  createdAt: string;
  notes: string;
}

export interface UserProfile {
  name: string;
  image?: string;
}

export interface ReminderSettings {
  enabled: boolean;
  messages: string[];
}

export interface HawlatStore {
  people: Person[];
  transactions: Transaction[];
  userProfile?: UserProfile;
  reminderSettings: ReminderSettings;
  lastGlobalReminderDate?: string; // New field to track daily popup
}

export enum ViewState {
  DASHBOARD = 'DASHBOARD',
  PEOPLE = 'PEOPLE',
  PERSON_DETAIL = 'PERSON_DETAIL',
  SETTINGS = 'SETTINGS'
}
