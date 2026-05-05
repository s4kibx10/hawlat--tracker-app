
import React, { useState, useEffect, useCallback } from 'react';
import { ViewState, Transaction, HawlatStore } from './types.ts';
import { getStore, addPerson, addTransaction, updatePersonNotes, deletePerson, updateTransactionStatus, deleteTransaction, updatePerson, updateTxReturnDate, acknowledgeTransactions, markGlobalReminderSeen, getLocalDate, fetchFromSupabase, syncToSupabase, STORAGE_KEY } from './logic.ts';
import { supabase } from './supabaseClient.ts';
import DashboardView from './components/DashboardView.tsx';
import PeopleListView from './components/PeopleListView.tsx';
import PersonDetailView from './components/PersonDetailView.tsx';
import SettingsView from './components/SettingsView.tsx';
import Navigation from './components/Navigation.tsx';
import LoginView from './components/LoginView.tsx';

import { Session } from '@supabase/supabase-js';

const App: React.FC = () => {
  const [store, setStore] = useState<HawlatStore>(getStore());
  const [isInitialFetchDone, setIsInitialFetchDone] = useState(false);
  const [fetchLoading, setFetchLoading] = useState(false);
  const fetchInProgress = React.useRef(false);
  const [currentView, setCurrentView] = useState<ViewState>(ViewState.DASHBOARD);
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [reminders, setReminders] = useState<{id: string, message: string}[]>([]);
  const [showReminders, setShowReminders] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const handleFetchFromSupabase = useCallback(async () => {
    if (fetchInProgress.current) return;
    fetchInProgress.current = true;
    setFetchLoading(true);
    
    try {
      console.log('Fetching data from Supabase...');
      const cloudStore = await fetchFromSupabase();
      
      if (!cloudStore) {
        console.log('No cloud data found or fetch failed.');
        setIsInitialFetchDone(true);
        setFetchLoading(false);
        fetchInProgress.current = false;
        return;
      }

      console.log('Cloud data fetched, merging...', cloudStore);

      const currentStore = getStore();
      
      // Merge people: use cloud data if it exists for an ID, otherwise keep local
      const mergedPeople = [...currentStore.people];
      
      if (cloudStore.people && cloudStore.people.length > 0) {
        cloudStore.people.forEach(cp => {
          const index = mergedPeople.findIndex(p => p.id === cp.id);
          if (index > -1) {
            mergedPeople[index] = cp; // Prefer cloud version
          } else {
            mergedPeople.push(cp);
          }
        });
      }

      // Merge transactions: same logic
      const mergedTxs = [...currentStore.transactions];
      if (cloudStore.transactions && cloudStore.transactions.length > 0) {
        cloudStore.transactions.forEach(ct => {
          const index = mergedTxs.findIndex(t => t.id === ct.id);
          if (index > -1) {
            mergedTxs[index] = ct; // Prefer cloud version
          } else {
            mergedTxs.push(ct);
          }
        });
      }

      const updatedStore: HawlatStore = {
        ...currentStore,
        people: mergedPeople,
        transactions: mergedTxs,
        userProfile: cloudStore.userProfile ? {
          ...currentStore.userProfile,
          ...(cloudStore.userProfile.name ? { name: cloudStore.userProfile.name } : {}),
          ...(cloudStore.userProfile.image ? { image: cloudStore.userProfile.image } : { image: currentStore.userProfile?.image })
        } : currentStore.userProfile,
        reminderSettings: cloudStore.reminderSettings || currentStore.reminderSettings
      };

      // Atomic updates
      setStore(updatedStore);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedStore));
      console.log('Store updated and saved to localStorage');
    } catch (err) {
      console.error('Fetch and merge error:', err);
    } finally {
      setIsInitialFetchDone(true);
      setFetchLoading(false);
      fetchInProgress.current = false;
    }
  }, []);
  
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    const saved = localStorage.getItem('theme');
    if (saved) return saved === 'dark';
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  // Supabase Auth Listener
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setAuthLoading(false);
      if (session) {
        setIsInitialFetchDone(false);
        handleFetchFromSupabase();
      } else {
        setIsInitialFetchDone(true);
      }
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      setSession(session);
      if (session) {
        setIsInitialFetchDone(false);
        handleFetchFromSupabase();
      } else if (event === 'SIGNED_OUT') {
        // Clear store ONLY on explicit logout to prevent data leak between accounts
        localStorage.removeItem(STORAGE_KEY);
        setStore(getStore());
        setIsInitialFetchDone(true);
      } else {
        // Other cases like refresh where session is null briefly
        setIsInitialFetchDone(true);
      }
    });

    return () => subscription.unsubscribe();
  }, [handleFetchFromSupabase]);

  // CRITICAL: Hide loading screen once the app is ready
  useEffect(() => {
    const hideLoader = () => {
      const loader = document.getElementById('loading-screen');
      if (loader) {
        loader.style.opacity = '0';
        setTimeout(() => {
          loader.style.display = 'none';
        }, 500);
      }
    };
    
    // Small delay to ensure first paint is done
    requestAnimationFrame(() => {
      setTimeout(hideLoader, 100);
    });
  }, []);

  useEffect(() => {
    const root = window.document.documentElement;
    if (isDarkMode) {
      root.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [isDarkMode]);

  useEffect(() => {
    if (store.reminderSettings.enabled && "Notification" in window) {
      if (Notification.permission === "default") {
        Notification.requestPermission();
      }
    }
  }, [store.reminderSettings.enabled]);

  useEffect(() => {
    if (!store.reminderSettings.enabled) {
      // Use an action frame to avoid synchronous state update in effect body
      requestAnimationFrame(() => setShowReminders(false));
      return;
    }

    const checkReminders = () => {
      const today = getLocalDate();
      if (store.lastGlobalReminderDate === today) return;
      
      const dueTxs = store.transactions.filter(tx => 
        tx.status === 'PENDING' && 
        tx.type === 'GIVEN' &&
        tx.returnDate && 
        tx.returnDate <= today && 
        tx.lastAcknowledgedDate !== today 
      );

      if (dueTxs.length > 0) {
        const activeReminders = dueTxs.map(tx => {
          const person = store.people.find(p => p.id === tx.personId);
          const name = person?.name || 'অজানা';
          const amount = tx.amount.toLocaleString('bn-BD');
          
          let finalMsg: string;
          if (tx.returnDate! < today) {
            finalMsg = `গতকালকে ${name} এর ${amount}৳ টাকা দেয়ার ডেট চলে গেছে, তুই আদায় করতে পারলি না বোকাচোদা 😡`;
          } else {
            const count = tx.reminderCount || 0;
            const level = Math.min(count, store.reminderSettings.messages.length - 1);
            const msgTemplate = store.reminderSettings.messages[level] || store.reminderSettings.messages[0];
            finalMsg = msgTemplate.replace(/{name}/g, name).replace(/{amount}/g, amount);
          }
          return { id: tx.id, message: finalMsg };
        });

        setReminders(activeReminders);
        setShowReminders(true);

        if ("Notification" in window && Notification.permission === "granted") {
          new Notification("টাকা আদায়ের তগিদ!", {
            body: activeReminders.map(r => r.message).join('\n')
          });
        }
      }
    };

    const timer = setTimeout(checkReminders, 2000);
    return () => clearTimeout(timer);
  }, [store.reminderSettings.enabled, store.transactions, store.people, store.lastGlobalReminderDate, store.reminderSettings.messages]);

  const refreshStore = () => setStore(getStore());

  // Sync Local Store to Supabase when session exists and initial fetch is done
  useEffect(() => {
    if (session && isInitialFetchDone && !fetchLoading) {
      syncToSupabase();
    }
  }, [store, session, isInitialFetchDone, fetchLoading]);

  const handleAddPerson = (name: string, relation: string, image?: string, phone?: string) => {
    addPerson({ name, relation, image, phone });
    refreshStore();
  };

  const handleUpdatePerson = (id: string, name: string, relation: string, image?: string, phone?: string) => {
    updatePerson(id, { name, relation, image, phone });
    refreshStore();
  };

  const handleAddTransaction = (tx: Omit<Transaction, 'id' | 'reminderCount'>) => {
    addTransaction(tx);
    refreshStore();
  };

  const handleAcknowledgeReminders = () => {
    acknowledgeTransactions(reminders.map(r => r.id));
    markGlobalReminderSeen();
    setShowReminders(false);
    refreshStore();
  };

  const handleCloseReminders = () => {
    markGlobalReminderSeen(); 
    setShowReminders(false);
    refreshStore();
  };

  const handleSelectPerson = (id: string) => {
    setSelectedPersonId(id);
    setCurrentView(ViewState.PERSON_DETAIL);
  };

  const handleLogout = useCallback(async () => {
    try {
      // Attempt a final sync if possible before clearing local data
      if (session) {
        await syncToSupabase();
      }
      await supabase.auth.signOut();
      setSession(null);
    } catch (err) {
      console.error('Logout error:', err);
      // Ensure we still clear UI state even if Supabase call fails
      setSession(null);
    }
  }, [session]);

  const renderView = () => {
    switch (currentView) {
      case ViewState.DASHBOARD:
        return <DashboardView store={store} onNavigatePeople={() => setCurrentView(ViewState.PEOPLE)} onSelectPerson={handleSelectPerson} />;
      case ViewState.PEOPLE:
        return (
          <PeopleListView 
            people={store.people} 
            transactions={store.transactions} 
            onAddPerson={handleAddPerson}
            onUpdatePerson={handleUpdatePerson}
            onSelectPerson={handleSelectPerson}
            onRefresh={refreshStore}
          />
        );
      case ViewState.PERSON_DETAIL: {
        const person = store.people.find(p => p.id === selectedPersonId);
        if (!person) { setCurrentView(ViewState.PEOPLE); return null; }
        const personTxs = store.transactions.filter(t => t.personId === person.id);
        return (
          <PersonDetailView 
            person={person} 
            transactions={personTxs}
            reminderMessages={store.reminderSettings.messages}
            onBack={() => setCurrentView(ViewState.PEOPLE)}
            onAddTransaction={handleAddTransaction}
            onUpdatePerson={handleUpdatePerson}
            onUpdateTxDate={(txId, date) => { updateTxReturnDate(txId, date); refreshStore(); }}
            onUpdateNotes={(id, notes) => { updatePersonNotes(id, notes); refreshStore(); }}
            onDeletePerson={(id) => { deletePerson(id); setCurrentView(ViewState.PEOPLE); refreshStore(); }}
            onToggleTxStatus={(id, status) => { updateTransactionStatus(id, status === 'PENDING' ? 'COMPLETED' : 'PENDING'); refreshStore(); }}
            onDeleteTx={(id) => { deleteTransaction(id); refreshStore(); }}
          />
        );
      }
      case ViewState.SETTINGS:
        return (
          <SettingsView 
            userProfile={store.userProfile!} 
            reminderSettings={store.reminderSettings} 
            isDarkMode={isDarkMode} 
            onThemeToggle={() => setIsDarkMode(!isDarkMode)} 
            onProfileUpdate={refreshStore}
            onLogout={handleLogout}
          />
        );
      default:
        return <DashboardView store={store} onNavigatePeople={() => setCurrentView(ViewState.PEOPLE)} onSelectPerson={handleSelectPerson} />;
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white dark:bg-slate-900">
        <div className="w-12 h-12 border-4 border-emerald-500/20 border-t-emerald-500 rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 px-4 py-12 flex flex-col items-center">
        <div className="mb-12 text-center">
          <h1 className="text-4xl font-black text-slate-800 dark:text-slate-100 uppercase tracking-tighter">Hawlat Tracker</h1>
          <p className="text-xs font-bold text-slate-400 uppercase tracking-[0.3em] mt-2">Personal Offline Ledger</p>
        </div>
        <LoginView onSuccess={handleFetchFromSupabase} />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-transparent text-slate-900 dark:text-slate-100 pb-32 transition-colors duration-300">
      {fetchLoading && (
        <div className="fixed inset-0 z-[2000] bg-white/60 dark:bg-slate-950/60 backdrop-blur-md flex flex-col items-center justify-center animate-fadeIn">
          <div className="w-12 h-12 border-4 border-emerald-500/20 border-t-emerald-500 rounded-full animate-spin mb-4"></div>
          <p className="text-xs font-black text-emerald-600 dark:text-emerald-400 uppercase tracking-[0.2em]">ক্লাউড ডেটা সিঙ্ক হচ্ছে...</p>
        </div>
      )}

      <header className="sticky top-0 z-50 bg-white/40 dark:bg-slate-900/40 backdrop-blur-xl border-b border-white/20 dark:border-slate-800 shadow-sm transition-all duration-300">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-400/80 to-teal-500/80 p-0.5 shadow-lg shadow-emerald-500/10 backdrop-blur-md">
              <div className="w-full h-full rounded-[0.5rem] bg-white/60 dark:bg-slate-900/60 flex items-center justify-center overflow-hidden">
                {store.userProfile?.image ? (
                  <img src={store.userProfile.image} className="w-full h-full object-cover" alt="User" />
                ) : (
                  <span className="text-emerald-500 font-bold text-xl">{store.userProfile?.name?.charAt(0) || 'হ'}</span>
                )}
              </div>
            </div>
            <div>
              <h1 className="font-bold text-base leading-none text-slate-800 dark:text-slate-100">{store.userProfile?.name || 'হাওলাত খাতা'}</h1>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-0.5">পার্সোনাল ট্র্যাকার</p>
            </div>
          </div>
          <button 
            onClick={() => setIsDarkMode(!isDarkMode)} 
            className="w-11 h-11 rounded-2xl bg-slate-50 dark:bg-slate-800 text-xl shadow-inner active:scale-95 transition-all flex items-center justify-center border border-slate-100 dark:border-slate-700"
          >
            {isDarkMode ? '🌞' : '🌙'}
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-4 md:p-6 lg:p-8 pt-4">
        {renderView()}
      </main>

      <Navigation currentView={currentView} onNavigate={setCurrentView} />

      {/* REMINDER ALERT POPUP */}
      {showReminders && reminders.length > 0 && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/70 backdrop-blur-md p-6 animate-fadeIn">
          <div className="bg-white dark:bg-slate-900 w-full max-w-sm rounded-[3rem] p-8 shadow-2xl border-4 border-rose-500 animate-slideUp text-center">
            <div className="w-20 h-20 bg-rose-50 dark:bg-rose-900/30 rounded-full flex items-center justify-center mx-auto mb-6 text-4xl animate-bounce">
              🚨
            </div>
            <h3 className="text-xl font-black text-rose-600 mb-4 uppercase tracking-tighter italic">টাকা আদায়ের সময় হয়েছে!</h3>
            
            <div className="space-y-3 max-h-[40vh] overflow-y-auto mb-8 px-1 custom-scrollbar text-left text-slate-800 dark:text-slate-100">
              {reminders.map((rem) => (
                <div key={rem.id} className="bg-slate-50 dark:bg-slate-800 p-5 rounded-2xl border-l-4 border-rose-500 shadow-sm">
                  <p className="text-sm font-bold leading-relaxed">
                    {rem.message}
                  </p>
                </div>
              ))}
            </div>

            <div className="flex flex-col gap-3">
              <button 
                onClick={handleAcknowledgeReminders}
                className="w-full py-4 bg-rose-500 hover:bg-rose-600 text-white font-black rounded-2xl shadow-lg shadow-rose-500/30 active:scale-95 transition-all uppercase tracking-widest"
              >
                বুঝেছি, আদায় করছি
              </button>
              <button 
                onClick={handleCloseReminders}
                className="text-xs font-bold text-slate-400 uppercase tracking-widest py-2 hover:text-slate-600 dark:hover:text-slate-200 transition-colors"
              >
                আজকে আর দেখাস না
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
