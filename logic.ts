
import { HawlatStore, Person, Transaction, UserProfile, ReminderSettings } from './types.ts';
import { supabase } from './supabaseClient.ts';

export const STORAGE_KEY = 'hawlat_tracker_v2_final';

// Helper to get local date string YYYY-MM-DD
export const getLocalDate = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const generateId = () => {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Better fallback to generating valid-looking UUID v4
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
};

const initialStore: HawlatStore = {
  people: [],
  transactions: [],
  userProfile: {
    name: 'ব্যবহারকারী',
    image: undefined
  },
  reminderSettings: {
    enabled: true,
    messages: [
      "আজকে {name} এর {amount}৳ দেয়ার ডেট, টাকা আদায় করো শালারপুতের থেকে",
      "আজকে {name} এর {amount}৳ দেয়ার ডেট, শালায় ঘুরাইতেছে, চুদির ভাইয়ের থেকে টাকা নে",
      "আজকে {name} মাদারচোদের {amount}৳ টাকা দেয়ার ডেট, আজকে বাইন্ধা টাকা আদায় করবি 😡"
    ]
  },
  lastGlobalReminderDate: undefined
};

export const getStore = (): HawlatStore => {
  const data = localStorage.getItem(STORAGE_KEY);
  if (!data) return initialStore;
  try {
    const parsed = JSON.parse(data);
    return { 
      ...initialStore, 
      ...parsed,
      reminderSettings: { ...initialStore.reminderSettings, ...(parsed.reminderSettings || {}) }
    };
  } catch {
    return initialStore;
  }
};

export const saveStore = (store: HawlatStore) => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
};

// Supabase Syncing Logic
export const syncToSupabase = async () => {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return;

    const store = getStore();
    const userId = session.user.id;

    // Sync People
    if (store.people.length > 0) {
      const peopleToSync = store.people.map(p => ({
        id: p.id,
        user_id: userId,
        name: p.name,
        relation: (p.relation || 'বন্ধুবান্ধব').toLowerCase(),
        phone: p.phone,
        image: p.image,
        notes: p.notes,
        created_at: p.createdAt
      }));
      console.log(`Syncing ${peopleToSync.length} people...`);
      const { error: pError } = await supabase.from('people').upsert(peopleToSync);
      if (pError) {
        console.error('CRITICAL: People Sync Failed', pError);
        // If people sync fails, transactions will likely fail too due to FK constraints
        // but we continue to try transactions anyway in case they already exist
      }
    }

    // Sync Transactions
    if (store.transactions.length > 0) {
      const validTxs = store.transactions.filter(t => t.id && t.personId && t.amount > 0);
      
      // Filter out transactions for people that aren't in the store to avoid FK issues
      const personIds = new Set(store.people.map(p => p.id));
      const syncableTxs = validTxs.filter(t => personIds.has(t.personId));

      if (syncableTxs.length > 0) {
        const txsToSync = syncableTxs.map(t => ({
          id: t.id,
          user_id: userId,
          person_id: t.personId,
          amount: Number(t.amount) || 0,
          type: (String(t.type).toUpperCase() === 'RECEIVED') ? 'RECEIVED' : 'GIVEN',
          purpose: t.purpose || 'Transaction',
          date: t.date || new Date().toISOString(),
          return_date: t.returnDate || null,
          status: (String(t.status).toUpperCase() === 'COMPLETED') ? 'COMPLETED' : 'PENDING',
          reminder_count: Number(t.reminderCount) || 0,
          last_acknowledged_date: t.lastAcknowledgedDate || null
        }));
        
        console.log(`Syncing ${txsToSync.length} transactions...`);
        const { error: tError } = await supabase.from('transactions').upsert(txsToSync);
        
        if (tError) {
          console.error('CRITICAL: Transaction Sync Failed', tError);
          // Only attempt a minimal sync if it was a column error, otherwise it won't help much
          if (tError.code === '42703') {
             const minimalTxs = txsToSync.map(({ id, user_id, person_id, amount, purpose, date }) => ({
               id, user_id, person_id, amount, purpose, date
             }));
             console.log('Attempting minimal fallback sync...');
             await supabase.from('transactions').upsert(minimalTxs);
          }
        } else {
          console.log('Transaction sync successful.');
        }
      }
    }

    // Sync Profile & Settings
    if (store.userProfile || store.reminderSettings) {
      const profileData = {
        id: userId,
        full_name: store.userProfile?.name,
        avatar_url: store.userProfile?.image,
        reminder_settings: store.reminderSettings
      };
      
      const { error } = await supabase.from('profiles').upsert(profileData);
      if (error) {
        console.error('Error syncing profile/settings:', error.message);
      }
    }
  } catch (err) {
    console.error('Fatal sync error:', err);
  }
};

export const fetchFromSupabase = async (): Promise<HawlatStore | null> => {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return null;

  const userId = session.user.id;

  const [peopleRes, txsRes, profileRes] = await Promise.all([
    supabase.from('people').select('*').eq('user_id', userId),
    supabase.from('transactions').select('*').eq('user_id', userId),
    supabase.from('profiles').select('*').eq('id', userId).maybeSingle()
  ]);

  if (peopleRes.error || txsRes.error) {
    console.error('Error fetching from Supabase', peopleRes.error, txsRes.error);
    return null;
  }

  const newStore: HawlatStore = {
    ...initialStore,
    people: (peopleRes.data || []).map(p => ({
      id: p.id,
      name: p.name || 'Unknown',
      relation: p.relation || '',
      phone: p.phone || '',
      image: p.image || '',
      notes: p.notes || '',
      createdAt: p.created_at || new Date().toISOString()
    })),
    transactions: (txsRes.data || []).map(t => ({
      id: t.id,
      personId: t.person_id || '',
      amount: Number(t.amount) || 0,
      type: (t.type?.toLowerCase() === 'received') ? 'RECEIVED' : 'GIVEN',
      purpose: t.purpose || '',
      date: t.date || new Date().toISOString(),
      returnDate: t.return_date,
      status: (t.status?.toUpperCase() === 'COMPLETED') ? 'COMPLETED' : 'PENDING',
      reminderCount: Number(t.reminder_count) || 0,
      lastAcknowledgedDate: t.last_acknowledged_date
    })),
    userProfile: profileRes.data ? { 
      name: profileRes.data.full_name || initialStore.userProfile.name, 
      image: profileRes.data.avatar_url || initialStore.userProfile.image 
    } : undefined,
    reminderSettings: profileRes.data?.reminder_settings ? {
      ...initialStore.reminderSettings,
      ...profileRes.data.reminder_settings
    } : initialStore.reminderSettings
  };

  return newStore;
};

export const markGlobalReminderSeen = () => {
  const store = getStore();
  store.lastGlobalReminderDate = getLocalDate();
  saveStore(store);
  syncToSupabase();
};

export const exportData = () => {
  const data = localStorage.getItem(STORAGE_KEY);
  if (!data) return;
  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `hawlat_backup_${getLocalDate()}.json`;
  a.click();
  URL.revokeObjectURL(url);
};

export const importData = (jsonString: string): boolean => {
  try {
    const parsed = JSON.parse(jsonString);
    if (parsed.people && Array.isArray(parsed.people)) {
      localStorage.setItem(STORAGE_KEY, jsonString);
      syncToSupabase();
      return true;
    }
    return false;
  } catch {
    return false;
  }
};

export const updateUserProfile = (profile: UserProfile) => {
  const store = getStore();
  store.userProfile = profile;
  saveStore(store);
  syncToSupabase();
};

export const updateReminderSettings = (settings: ReminderSettings) => {
  const store = getStore();
  store.reminderSettings = settings;
  saveStore(store);
  syncToSupabase();
};

export const addPerson = (person: Omit<Person, 'id' | 'createdAt' | 'notes'>): Person => {
  const store = getStore();
  const newPerson: Person = {
    ...person,
    id: generateId(),
    createdAt: new Date().toISOString(),
    notes: ''
  };
  store.people.push(newPerson);
  saveStore(store);
  syncToSupabase();
  return newPerson;
};

export const updatePerson = (id: string, updates: Partial<Omit<Person, 'id' | 'createdAt'>>) => {
  const store = getStore();
  const index = store.people.findIndex(p => p.id === id);
  if (index !== -1) {
    store.people[index] = { ...store.people[index], ...updates };
    saveStore(store);
    syncToSupabase();
  }
};

export const addTransaction = (transaction: Omit<Transaction, 'id' | 'reminderCount'>): Transaction => {
  const store = getStore();
  const newTransaction: Transaction = {
    ...transaction,
    id: generateId(),
    reminderCount: 0
  };
  store.transactions.push(newTransaction);
  saveStore(store);
  syncToSupabase();
  return newTransaction;
};

export const updateTxReturnDate = (txId: string, newDate: string) => {
  const store = getStore();
  const tx = store.transactions.find(t => t.id === txId);
  if (tx) {
    tx.returnDate = newDate;
    tx.reminderCount = (tx.reminderCount || 0) + 1;
    tx.lastAcknowledgedDate = undefined; 
    saveStore(store);
    syncToSupabase();
  }
};

export const acknowledgeTransactions = (txIds: string[]) => {
  const store = getStore();
  const today = getLocalDate();
  store.transactions.forEach(tx => {
    if (txIds.includes(tx.id)) {
      tx.lastAcknowledgedDate = today;
    }
  });
  saveStore(store);
  syncToSupabase();
};

export const updateTransactionStatus = (txId: string, status: 'PENDING' | 'COMPLETED') => {
  const store = getStore();
  const tx = store.transactions.find(t => t.id === txId);
  if (tx) {
    tx.status = status;
    saveStore(store);
    syncToSupabase();
  }
};

export const deleteTransaction = async (txId: string) => {
  const store = getStore();
  store.transactions = store.transactions.filter(t => t.id !== txId);
  saveStore(store);
  
  const { data: { session } } = await supabase.auth.getSession();
  if (session) {
    await supabase.from('transactions').delete().eq('id', txId);
  }
};

export const deletePerson = async (id: string) => {
  const store = getStore();
  store.people = store.people.filter(p => p.id !== id);
  store.transactions = store.transactions.filter(tx => tx.personId !== id);
  saveStore(store);

  const { data: { session } } = await supabase.auth.getSession();
  if (session) {
    await Promise.all([
      supabase.from('people').delete().eq('id', id),
      supabase.from('transactions').delete().eq('person_id', id)
    ]);
  }
};

export const updatePersonNotes = (personId: string, notes: string) => {
  const store = getStore();
  const person = store.people.find(person => person.id === personId);
  if (person) {
    person.notes = notes;
    saveStore(store);
    syncToSupabase();
  }
};

export const clearAllData = async () => {
  localStorage.removeItem(STORAGE_KEY);
  const { data: { session } } = await supabase.auth.getSession();
  if (session) {
    const userId = session.user.id;
    await Promise.all([
      supabase.from('people').delete().eq('user_id', userId),
      supabase.from('transactions').delete().eq('user_id', userId)
    ]);
  }
};
