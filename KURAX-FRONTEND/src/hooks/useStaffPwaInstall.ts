import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function getInstalledStorageKey(installContext: string) {
  return `kurax:pwa-installed:${installContext}`;
}

function isInstallationRemembered(installContext: string) {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(getInstalledStorageKey(installContext)) === 'true';
  } catch (error) {
    console.warn('Could not read the PWA installation state.', error);
    return false;
  }
}

function rememberInstallation(installContext: string, installed: boolean) {
  if (typeof window === 'undefined') return;
  try {
    const key = getInstalledStorageKey(installContext);
    if (installed) window.localStorage.setItem(key, 'true');
    else window.localStorage.removeItem(key);
  } catch (error) {
    console.warn('Could not save the PWA installation state.', error);
  }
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
  const [isInstalled, setIsInstalled] = useState(
    () => isStandaloneMode() || isInstallationRemembered(installContext)
  );
  const [isIos, setIsIos] = useState(() => isIosSafari() && !isStandaloneMode());

  useEffect(() => {
    const displayMode = window.matchMedia('(display-mode: standalone)');
    const updateDisplayMode = () => {
      const standalone = isStandaloneMode();
      if (standalone) rememberInstallation(installContext, true);
      setIsStandalone(standalone);
      setIsInstalled(standalone || isInstallationRemembered(installContext));
      setIsIos(isIosSafari() && !standalone);
    };

    updateDisplayMode();
    displayMode.addEventListener('change', updateDisplayMode);
    return () => displayMode.removeEventListener('change', updateDisplayMode);
  }, [installContext]);

  useEffect(() => {
    setDeferredPrompt(null);
    if (!isEligible) return undefined;

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      if (!isBeforeInstallPromptEvent(event) || isStandaloneMode()) return;
      rememberInstallation(installContext, false);
      setIsInstalled(false);
      setDeferredPrompt(event);
    };
    const handleAppInstalled = () => {
      rememberInstallation(installContext, true);
      setDeferredPrompt(null);
      setIsStandalone(true);
      setIsInstalled(true);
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
      const choice = await prompt.userChoice;
      if (choice.outcome === 'accepted') {
        rememberInstallation(installContext, true);
        setIsInstalled(true);
      }
    } finally {
      setDeferredPrompt(current => current === prompt ? null : current);
    }
  }, [deferredPrompt, installContext, isEligible]);

  return {
    canInstall: isEligible && Boolean(deferredPrompt) && !isInstalled,
    isIos,
    isStandalone,
    isInstalled,
    installApp,
  };
}

export function useStaffPwaInstall(isStaff: boolean) {
  return usePwaInstall(isStaff, 'staff');
}
