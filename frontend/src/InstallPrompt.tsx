import { useEffect, useState } from 'react';
import { seasonLogo, type Season } from './SeasonalIntro';

interface BrowserInstallEvent extends Event {
  prompt(): Promise<unknown>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const dismissalKey = 'tripbuild-install-dismissed';
let pendingInstall: BrowserInstallEvent | null = null;

function installationMode() {
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(navigator.userAgent);
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone ||
    ['standalone', 'fullscreen', 'minimal-ui'].some(mode => window.matchMedia(`(display-mode: ${mode})`).matches);
  return { ios, android, standalone };
}

// Capture the browser event even if React is still rendering the first page.
window.addEventListener('beforeinstallprompt', event => {
  if (!installationMode().android || window.location.pathname.replace(/\/$/, '') === '/manager') return;
  event.preventDefault();
  pendingInstall = event as BrowserInstallEvent;
});

function wasDismissed() {
  try { return localStorage.getItem(dismissalKey) === '1'; }
  catch { return false; }
}

export default function InstallPrompt({ season, visible }: { season: Season; visible: boolean }) {
  const [device] = useState(installationMode);
  const [dismissed, setDismissed] = useState(wasDismissed);
  const [installed, setInstalled] = useState(Boolean(device.standalone));
  const [nativeAvailable, setNativeAvailable] = useState(Boolean(pendingInstall));
  const [instructions, setInstructions] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    function onPrompt() { setNativeAvailable(Boolean(pendingInstall)); }
    function onInstalled() { pendingInstall = null; setNativeAvailable(false); setInstalled(true); }
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    onPrompt();
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  function dismiss() {
    setDismissed(true);
    try { localStorage.setItem(dismissalKey, '1'); } catch { /* Optional storage. */ }
  }

  async function install() {
    if (busy) return;
    if (!pendingInstall) { setInstructions(true); return; }
    const event = pendingInstall;
    pendingInstall = null;
    setNativeAvailable(false);
    setBusy(true);
    try {
      await event.prompt();
      const { outcome } = await event.userChoice;
      if (outcome === 'accepted') setInstalled(true);
      else dismiss();
    } catch { setInstructions(true); }
    finally { setBusy(false); }
  }

  if (!visible || installed || dismissed || (!device.android && !device.ios)) return null;
  const action = device.ios ? 'Как добавить' : nativeAvailable ? 'Установить' : 'Как установить';

  return <aside className="install-prompt" aria-label="Установка TripBuild">
    <img className="install-prompt-logo" src={seasonLogo(season)} alt=""/>
    <div className="install-prompt-copy"><strong>TripBuild на рабочем экране</strong><p>Открывайте свои путешествия одним касанием.</p></div>
    <button className="primary install-prompt-action" disabled={busy} onClick={() => void install()}>{busy ? 'Подождите…' : action}</button>
    <button className="icon-button install-prompt-close" aria-label="Закрыть предложение установки" onClick={dismiss}>×</button>
    {instructions && <p className="install-prompt-instructions" role="status">{device.ios
      ? 'В Safari нажмите «Поделиться», выберите «На экран Домой» и нажмите «Добавить». Если доступно, включите «Открыть как веб-приложение».'
      : 'Откройте TripBuild в Chrome, нажмите меню ⋮ и выберите «Установить приложение» или «Добавить на главный экран».'}</p>}
  </aside>;
}
