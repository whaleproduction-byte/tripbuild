import { useEffect, useState } from 'react';

const seasons = ['winter', 'spring', 'summer', 'autumn'] as const;
export type Season = typeof seasons[number];

export function currentSeason(date = new Date()): Season {
  return seasons[Math.floor((date.getMonth() + 1) % 12 / 3)];
}

export function seasonLogo(season: Season) {
  return `/logo-${season}.svg`;
}

const introKey = 'tripbuild-season-intro';

function shouldPlay() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  try { return sessionStorage.getItem(introKey) !== 'seen'; }
  catch { return false; }
}

export function SeasonalIntro({ season }: { season: Season }) {
  const [visible, setVisible] = useState(shouldPlay);
  useEffect(() => {
    if (!visible) return;
    try { sessionStorage.setItem(introKey, 'seen'); } catch { /* Optional storage. */ }
    const timer = window.setTimeout(() => setVisible(false), 3000);
    function close(event: KeyboardEvent) { if (event.key === 'Escape') setVisible(false); }
    window.addEventListener('keydown', close);
    return () => { window.clearTimeout(timer); window.removeEventListener('keydown', close); };
  }, [visible]);
  if (!visible) return null;
  const seasonIndex = seasons.indexOf(season);
  const sequence = [...seasons.slice(seasonIndex + 1), ...seasons.slice(0, seasonIndex + 1)];
  return <div className="season-intro" aria-hidden="true" onClick={() => setVisible(false)}>
    <div className="season-intro-stage">
      {sequence.map((value, index) => <img className={`season-intro-logo season-step-${index}`} key={value} src={seasonLogo(value)} alt="" />)}
      <span className="season-intro-wordmark">TripBuild</span>
    </div>
  </div>;
}
