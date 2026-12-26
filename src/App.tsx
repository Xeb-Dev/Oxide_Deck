import { useState, useEffect } from "react";
import Layout from "./components/Layout";
import Dashboard from "./pages/Dashboard";
import Folders from "./pages/Folders";
import CreateFlashcard from "./pages/CreateFlashcard";
import Revision from "./pages/Revision";
import SettingsPage from "./pages/Settings";
import TestPage from "./pages/Test";
import ScoresPage from "./pages/Scores";
import MockExamPage from "./pages/MockExam";
import MemorizePage from "./pages/Memorize";
import DiagramsPage from "./pages/Diagrams";
import { loadWebDavConfig, getSyncIntervalSeconds } from "./services/webdavService";
import {
  performOptimizedPeriodicSync,
  triggerBackgroundSyncIfEnabled,
} from "./services/syncEngine";
import "./App.css";

interface NavigationState {
  page: 'dashboard' | 'folders' | 'create' | 'revision' | 'settings' | 'tests' | 'scores' | 'mock' | 'memorize' | 'diagrams';
  deckId?: string;
  folderId?: string;
  subjectId?: string;
  revisionMode?: 'flashcard' | 'quiz' | 'teach';
  memorizeMode?: 'texts' | 'keywords' | 'translations';
  quickText?: string;
  openModal?: 'subject' | 'folder' | 'deck';
  createTab?: 'manual' | 'ai-text' | 'ai-url' | 'ai-camera' | 'ai-pdf';
  returnNav?: {
    page: 'dashboard' | 'folders' | 'create' | 'revision' | 'settings' | 'tests' | 'scores' | 'mock' | 'memorize' | 'diagrams';
    deckId?: string;
    folderId?: string;
    subjectId?: string;
  };
}

import ToastBanner from "./components/ToastBanner";
import VersionUpdateBanner from "./components/VersionUpdateBanner";
import ConfirmModal from "./components/ConfirmModal";
import AIConsentModal from "./components/AIConsentModal";
import ReportAIContentModal from "./components/ReportAIContentModal";

function App() {
  const [currentNav, setCurrentNav] = useState<NavigationState>({
    page: 'dashboard'
  });
  
  const [isMockExamActive, setIsMockExamActive] = useState(false);
  const [hasUnsavedFlashcards, setHasUnsavedFlashcards] = useState(false);
  const [pendingNav, setPendingNav] = useState<NavigationState | null>(null);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const [showCreateLeaveConfirm, setShowCreateLeaveConfirm] = useState(false);

  // A refresh counter to trigger sidebar reloads when database updates occur (adding folders/decks)
  const [sidebarRefreshTrigger, setSidebarRefreshTrigger] = useState(0);

  const triggerSidebarRefresh = () => {
    setSidebarRefreshTrigger(prev => prev + 1);
  };

  // Background WebDAV Auto-Sync on Launch & Screen Resume
  useEffect(() => {
    let resumeTimeout: any = null;

    const runResumeSync = (delayMs: number) => {
      const webdavConfig = loadWebDavConfig();
      if (
        webdavConfig.enabled &&
        webdavConfig.serverUrl.trim() &&
        webdavConfig.username.trim()
      ) {
        if (resumeTimeout) clearTimeout(resumeTimeout);
        // Wait for Android OS network radio to finish reconnecting DHCP/DNS after sleep
        resumeTimeout = setTimeout(() => {
          performOptimizedPeriodicSync()
            .then((res) => {
              if (res.success && res.stats) {
                triggerSidebarRefresh();
              }
            })
            .catch((e) => console.warn("On-resume WebDAV sync check failed:", e));
        }, delayMs);
      }
    };

    // Initial launch sync (1.5s delay to let device network settle)
    runResumeSync(1500);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        runResumeSync(1500);
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      if (resumeTimeout) clearTimeout(resumeTimeout);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  // Background Periodic WebDAV Interval Sync (Optimized Differential Change Detection)
  useEffect(() => {
    let timer: any = null;
    let currentIntervalSec = -1;
    let currentEnabled = false;

    const setupInterval = () => {
      // If the app is minimized or screen is off, do not run in-app timer (WorkManager handles background sync)
      if (document.visibilityState === 'hidden') {
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
        return;
      }

      const webdavConfig = loadWebDavConfig();
      const intervalSec = getSyncIntervalSeconds(webdavConfig);
      const isEnabled = Boolean(
        webdavConfig.enabled &&
        webdavConfig.serverUrl.trim() &&
        webdavConfig.username.trim()
      );

      // Only restart timer if interval or enabled state actually changed
      if (
        intervalSec === currentIntervalSec &&
        isEnabled === currentEnabled &&
        timer !== null
      ) {
        return;
      }

      currentIntervalSec = intervalSec;
      currentEnabled = isEnabled;

      if (timer) {
        clearInterval(timer);
        timer = null;
      }

      if (intervalSec <= 0 || !isEnabled) {
        return;
      }

      const intervalMs = intervalSec * 1000;
      timer = setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        performOptimizedPeriodicSync()
          .then((res) => {
            if (res.success && res.stats) {
              triggerSidebarRefresh();
            }
          })
          .catch((e) => console.warn("Periodic WebDAV interval sync failed:", e));
      }, intervalMs);
    };

    setupInterval();

    const handleConfigChange = () => {
      setupInterval();
    };

    const handleVisibilityChange = () => {
      setupInterval();
    };

    window.addEventListener("webdav-config-changed", handleConfigChange);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      if (timer) clearInterval(timer);
      window.removeEventListener("webdav-config-changed", handleConfigChange);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  // Global listener for sync completions to refresh sidebar folders and deck trees
  useEffect(() => {
    const handleSyncComplete = (e: any) => {
      if (e?.detail?.success) {
        triggerSidebarRefresh();
      }
    };
    window.addEventListener("webdav-sync-completed", handleSyncComplete);
    return () => {
      window.removeEventListener("webdav-sync-completed", handleSyncComplete);
    };
  }, []);

  const handleNavChange = (newNav: NavigationState) => {
    if (currentNav.page === 'revision' && (newNav.page !== 'revision' || currentNav.deckId !== newNav.deckId)) {
      triggerBackgroundSyncIfEnabled("exit-revision", true);
    }

    if (isMockExamActive && newNav.page !== 'mock') {
      setPendingNav(newNav);
      setShowLeaveConfirm(true);
      return;
    }

    if (currentNav.page === 'create' && newNav.page !== 'create' && hasUnsavedFlashcards) {
      setPendingNav(newNav);
      setShowCreateLeaveConfirm(true);
      return;
    }

    setCurrentNav(newNav);
  };

  const handleConfirmLeave = () => {
    setIsMockExamActive(false);
    setShowLeaveConfirm(false);
    if (pendingNav) {
      setCurrentNav(pendingNav);
      setPendingNav(null);
    }
  };

  const handleCancelLeave = () => {
    setShowLeaveConfirm(false);
    setPendingNav(null);
  };

  const handleConfirmCreateLeave = () => {
    setShowCreateLeaveConfirm(false);
    if (pendingNav) {
      setCurrentNav(pendingNav);
      setPendingNav(null);
    }
  };

  const handleCancelCreateLeave = () => {
    setShowCreateLeaveConfirm(false);
    setPendingNav(null);
  };

  const renderContent = () => {
    switch (currentNav.page) {
      case 'dashboard':
        return <Dashboard setCurrentNav={handleNavChange} />;
      case 'folders':
        return (
          <Folders 
            currentNav={currentNav} 
            setCurrentNav={handleNavChange} 
            onSidebarRefresh={triggerSidebarRefresh} 
          />
        );
      case 'create':
        return (
          <CreateFlashcard 
            currentNav={currentNav} 
            onSidebarRefresh={triggerSidebarRefresh} 
            onUnsavedChange={setHasUnsavedFlashcards}
          />
        );
      case 'revision':
        return <Revision currentNav={currentNav} setCurrentNav={handleNavChange} />;
      case 'tests':
        return <TestPage currentNav={currentNav} setCurrentNav={handleNavChange} />;
      case 'mock':
        return (
          <MockExamPage 
            currentNav={currentNav} 
            setCurrentNav={handleNavChange} 
            onExamActiveChange={setIsMockExamActive}
          />
        );
      case 'memorize':
        return <MemorizePage currentNav={currentNav} setCurrentNav={handleNavChange} />;
      case 'diagrams':
        return (
          <DiagramsPage
            currentNav={currentNav}
            setCurrentNav={handleNavChange}
            onSidebarRefresh={triggerSidebarRefresh}
          />
        );
      case 'scores':
        return <ScoresPage setCurrentNav={handleNavChange} />;
      case 'settings':
        return <SettingsPage />;
      default:
        return <Dashboard setCurrentNav={handleNavChange} />;
    }
  };

  return (
    <>
      <ToastBanner />
      <VersionUpdateBanner />
      <AIConsentModal />
      <ReportAIContentModal />
      <ConfirmModal
        isOpen={showLeaveConfirm}
        title="Leave Mock Exam?"
        message="Are you sure you want to navigate away? All your current answers, timer countdown, and unsubmitted progress will be lost."
        confirmLabel="Leave Exam"
        cancelLabel="Stay in Exam"
        variant="danger"
        onConfirm={handleConfirmLeave}
        onCancel={handleCancelLeave}
      />
      <ConfirmModal
        isOpen={showCreateLeaveConfirm}
        title="Unsaved Flashcards"
        message="You have unsaved flashcards on this page. Your progress is automatically saved to drafts and will be restored when you return.

Tip: You don't need to leave this page to create a deck — you can create a new deck directly here using the '+ New Deck' button."
        confirmLabel="Leave Page (Draft Saved)"
        cancelLabel="Stay on Page"
        variant="warning"
        onConfirm={handleConfirmCreateLeave}
        onCancel={handleCancelCreateLeave}
      />
      <Layout 
        currentNav={currentNav} 
        setCurrentNav={handleNavChange} 
        refreshTrigger={sidebarRefreshTrigger}
      >
        {renderContent()}
      </Layout>
    </>
  );
}

export default App;
