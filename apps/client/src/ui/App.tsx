import { sound } from '../game/audio/Sound.ts';
import { setPortraitSource } from './portraits.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Game, type HudSnapshot } from '../game/Game.ts';
import { initialQuality, saveQuality, type QualityLevel } from '../game/quality.ts';
import { HUD } from './HUD.tsx';
import { Credit, Logo, PauseMenu } from './PauseMenu.tsx';
import { Lobby } from './Lobby.tsx';

declare global {
  interface Window {
    /** Dev-only handle for debugging and automated play-testing. */
    __stormdrop?: Game;
  }
}

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const [hud, setHud] = useState<HudSnapshot | null>(null);
  const [quality] = useState<QualityLevel>(initialQuality);
  const [menuOpen, setMenuOpen] = useState(true);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<number | null>(0);
  const [lockFailed, setLockFailed] = useState(false);
  /** Outside a match: the lobby, unless walking around the practice island. */
  const [inMatch, setInMatch] = useState(false);

  // Audio may only start after a click or key press; lobby music plays outside matches.
  useEffect(() => {
    const unlock = () => sound.unlock();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);
  useEffect(() => { sound.music(inMatch ? 'off' : 'lobby'); }, [inMatch]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current!;
    let game: Game | null = null;
    let cancelled = false;
    setLoading(0);
    Game.create(canvas, { quality, onHud: setHud }, (f) => !cancelled && setLoading(f))
      .then((g) => {
        if (cancelled) {
          g.dispose();
          return;
        }
        game = g;
        gameRef.current = g;
        setPortraitSource((list) => g.portraits(list));
        if (import.meta.env.DEV) { window.__stormdrop = g; (window as unknown as { __sound: typeof sound }).__sound = sound; }
        // Playing == mouse captured. Losing the lock (Esc, alt-tab) opens the menu.
        g.input.onLockChange = (locked) => {
          setMenuOpen(!locked && !g.inventoryOpen);
          if (locked) setLockFailed(false);
        };
        g.start();
        setInMatch(!!g.net);
        setReady(true);
        setLoading(null);
      })
      .catch((e: unknown) => {
        console.error(e);
        if (cancelled) return;
        const webgl = e instanceof Error && /webgl|context/i.test(e.message);
        setError(webgl
          ? 'Your browser could not start 3D graphics (WebGL). Try updating your browser or enabling hardware acceleration.'
          : 'The game files could not be loaded. Check your connection and refresh the page.');
        setLoading(null);
      });
    return () => {
      cancelled = true;
      if (game) {
        game.dispose();
        if (window.__stormdrop === game) delete window.__stormdrop;
      }
      gameRef.current = null;
    };
  }, [quality]);

  const play = useCallback(async () => {
    const g = gameRef.current;
    if (!g) return;
    setStarted(true);
    // The menu closes when the lock is granted (onLockChange). If the browser refuses
    // (e.g. clicked again too soon after Esc), say so and let the player retry.
    const ok = await g.input.requestLock();
    setLockFailed(!ok);
  }, []);

  const lineup = useCallback((looks: string[] | null) => {
    gameRef.current?.setShowcase(looks);
  }, []);
  const lobbyEmote = useCallback((clip: string) => gameRef.current?.lobbyEmote(clip), []);

  // Leave the match for good: back to the lobby (the party is waiting there).
  const leave = useCallback(async () => {
    await gameRef.current?.net?.abandon();
    location.reload();
  }, []);

  const changeQuality = useCallback((q: QualityLevel) => {
    if (q === quality) return;
    saveQuality(q);
    // Antialiasing can only be chosen when the WebGL context is created, so reload.
    const url = new URL(location.href);
    url.searchParams.delete('quality');
    location.replace(url.toString());
  }, [quality]);

  return (
    <div className="app">
      <canvas ref={canvasRef} className="game-canvas" />
      {error && (
        <div className="overlay center">
          <div className="loading">
            <Logo />
            <div className="notice">{error}</div>
          </div>
        </div>
      )}
      {hud && gameRef.current && !(menuOpen && !inMatch) && <HUD hud={hud} map={gameRef.current.map} onLeave={leave} game={gameRef.current} />}
      {loading !== null && !error && (
        <div className="overlay center">
          <div className="loading">
            <Logo />
            <div>
              <div className="loading-row">
                <span>Loading the island</span>
                <b>{Math.round(loading * 100)}%</b>
              </div>
              <div className="loading-bar"><div style={{ width: `${Math.round(loading * 100)}%` }} /></div>
            </div>
            <Credit />
          </div>
        </div>
      )}
      {menuOpen && !error && ready && !inMatch && (
        <Lobby onLineup={lineup} onEmote={lobbyEmote} onPractice={play} quality={quality} onQuality={changeQuality} />
      )}
      {lockFailed && !inMatch && menuOpen && ready && (
        <div className="lobby-lockfail notice">The browser didn&apos;t capture the mouse. Wait a second and try again, in a normal Chrome, Edge or Firefox tab.</div>
      )}
      {menuOpen && !error && ready && inMatch && !(hud?.match && (!hud.match.combat.alive || hud.match.result)) && (
        <PauseMenu firstTime={!started} quality={quality} lockFailed={lockFailed} onPlay={play} onQuality={changeQuality} />
      )}
    </div>
  );
}
