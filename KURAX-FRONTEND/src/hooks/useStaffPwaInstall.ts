import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function isBeforeInstallPromptEvent(event: Event): event is BeforeInstallPromptEvent {
  const candidate = event as Event & Partial<BeforeInstallPromptEvent>;
  return typeof candidate.prompt === 'function' && candidate.userChoice !== undefined;
}

function isStandaloneMode() {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(display-mode: standalone)').matches
    || (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function isIosSafari() {
  if (typeof window === 'undefined') return false;
  const userAgent = window.navigator.userAgent;
  const isAppleMobile = /iPhone|iPad|iPod/i.test(userAgent)
    || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(userAgent)
    && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(userAgent);
  return isAppleMobile && isSafari;
}

export function usePwaInstall(isEligible: boolean, installContext: string) {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(isStandaloneMode);
  const [isIos, setIsIos] = useState(() => isIosSafari() && !isStandaloneMode());

  useEffect(() => {
    const displayMode = window.matchMedia('(display-mode: standalone)');
    const updateDisplayMode = () => {
      const standalone = isStandaloneMode();
      setIsStandalone(standalone);
      setIsIos(isIosSafari() && !standalone);
    };

    updateDisplayMode();
    displayMode.addEventListener('change', updateDisplayMode);
    return () => displayMode.removeEventListener('change', updateDisplayMode);
  }, []);

  useEffect(() => {
    setDeferredPrompt(null);
    if (!isEligible) return undefined;

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      if (isBeforeInstallPromptEvent(event)) setDeferredPrompt(event);
    };
    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
      setIsIos(false);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, [installContext, isEligible]);

  const installApp = useCallback(async () => {
    if (!isEligible || !deferredPrompt) return;
    const prompt = deferredPrompt;
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } finally {
      setDeferredPrompt(current => current === prompt ? null : current);
    }
  }, [deferredPrompt, isEligible]);

  return {
    canInstall: isEligible && Boolean(deferredPrompt) && !isStandalone,
    isIos,
    isStandalone,
    installApp,
  };
}

export function useStaffPwaInstall(isStaff: boolean) {
  return usePwaInstall(isStaff, 'staff');
}
