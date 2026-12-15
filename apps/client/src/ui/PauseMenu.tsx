import type { QualityLevel } from '../game/quality.ts';

interface Props {
  firstTime: boolean;
  lockFailed: boolean;
  quality: QualityLevel;
  onPlay: () => void;
  onQuality: (q: QualityLevel) => void;
}

export const CONTROLS: [string, string][] = [
  ['WASD', 'Move'],
  ['Mouse', 'Look'],
  ['Shift', 'Sprint (hold)'],
  ['Space', 'Jump'],
  ['L-Ctrl', 'Crouch (toggle)'],
  ['Q X C V', 'Build wall / floor / ramp / roof'],
  ['L-Click', 'Fire / place / swing'],
  ['R-Click', 'Aim / change material'],
  ['R', 'Reload / rotate ramp'],
  ['F', 'Pickaxe'],
  ['1 - 5', 'Weapons and items'],
  ['Tab', 'Inventory (drag to reorder)'],
  ['E', 'Pick up'],
  ['B', 'Emote'],
  ['M', 'Fill materials (test)'],
  ['P', 'Back to spawn (test)'],
  ['Esc', 'Pause / free mouse'],
];

/** Studio credit, shown on the loading screens. */
export function Credit() {
  return (
    <div className="credit">
      <small>Developed by</small>
      <b>Lacude Studios</b>
      <span>B.OLI</span>
    </div>
  );
}

export function Logo() {
  return (
    <h1 className="logo">
      <span className="l1">STORMDROP</span>
      <span className="l2"><span>ROYALE</span></span>
    </h1>
  );
}

export function PauseMenu({ firstTime, lockFailed, quality, onPlay, onQuality }: Props) {
  return (
    <div className="overlay">
      <div className="menu">
        <div className="menu-hero">
          <Logo />
          <p className="tagline">Battle royale prototype · up to 50 players</p>

          <button className="play-button" onClick={onPlay} autoFocus>
            <span><em>{firstTime ? 'Drop in' : 'Resume'}</em></span>
          </button>
          {lockFailed && (
            <div className="notice">The browser didn&apos;t capture the mouse. Wait a second and press Play again. If it keeps happening, open the game in a normal Chrome, Edge or Firefox tab (built-in app previews often block mouse capture).</div>
          )}
        </div>

        <div className="menu-side">
          <section className="card cut">
            <h2>Controls</h2>
            <div className="controls">
              {CONTROLS.map(([k, v]) => (
                <div key={k} className="control-row">
                  <kbd>{k}</kbd>
                  <span>{v}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="card cut">
            <h2>Graphics</h2>
            <div className="segmented">
              {(['low', 'medium', 'high'] as const).map((q) => (
                <button key={q} className={q === quality ? 'active' : ''} onClick={() => onQuality(q)}>
                  <span>{q}</span>
                </button>
              ))}
            </div>
            <p className="fine">Changing graphics reloads the page.</p>
          </section>
        </div>
      </div>
    </div>
  );
}
