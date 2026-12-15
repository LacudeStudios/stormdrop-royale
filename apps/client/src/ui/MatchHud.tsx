import { COSMETIC } from '@stormdrop/shared';
import { AMMO_TYPES, WEAPONS, isWeapon, type ItemId } from '@stormdrop/shared';

/** Guns that show a scope when aiming: every sniper and marksman rifle. */
export const SCOPED = new Set(['sniper', 'dmr']);
import type { MatchHud as MatchHudData } from '../game/Game.ts';
import { keyFor, keyLabel } from '../game/keybinds.ts';

const AMMO_LABEL = { light: 'Light', medium: 'Medium', heavy: 'Heavy', shells: 'Shells' } as const;

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const ordinal = (n: number) => `#${n}`;

export function MatchHud({ m, onLeave }: { m: MatchHudData; onLeave: () => void }) {
  const c = m.combat;
  const held = c.selected >= 0 ? c.slots[c.selected] : null;
  const ammoType = held && isWeapon(held.id) ? WEAPONS[held.id].ammo : null;
  const storm = m.storm;

  return (
    <>
      {/* Top centre: phase / storm / players alive */}
      <div className="match-top">
        {m.phase === 'warmup' ? (
          <div className="match-pill warm">
            {m.startsIn > 0 ? <>Match starts in <b>{m.startsIn}</b></> : <>Waiting for players</>}
            <span className="warm-note"> · Spawn island: guns do no damage</span>
          </div>
        ) : storm && m.phase === 'battle' ? (
          <div className={`match-pill ${storm.stage === 'shrink' ? 'shrink' : ''}`}>
            <span className="storm-ico" />
            {storm.stage === 'shrink' ? 'Storm closing' : storm.nr < storm.r ? 'Storm moves in' : 'Final zone'}
            {storm.remaining > 0 && <b>{fmtTime(storm.remaining)}</b>}
          </div>
        ) : null}
        <div className="match-pill alive"><span className="alive-ico" /><b>{m.alive}</b> left</div>
        {c.elims > 0 && <div className="match-pill elims"><b>{c.elims}</b> elims</div>}
      </div>

      {m.inStorm && <div className="storm-vignette" />}
      {m.inBus && <div className="bus-prompt"><span className="key">SPACE</span> Jump from the bus</div>}
      {m.hurt && (
        Number.isNaN(m.hurt.angle)
          ? <div className="hurt-flash" key={m.hurt.at} />
          : <div className="hurt-arc" key={m.hurt.at} style={{ transform: `translate(-50%,-50%) rotate(${-m.hurt.angle}rad)` }} />
      )}
      {c.hitmarker > 0 && performance.now() - c.hitmarker < 180 && (
        <div className={`hitmarker ${c.headshot ? 'head' : ''}`}><i /><i /><i /><i /></div>
      )}
      {m.notice && (
        <div className="notice-banner" key={m.notice.at}><strong>{m.notice.text}</strong><small>{m.notice.sub}</small></div>
      )}
      {m.elimBanner && (
        <div className="elim-banner" key={m.elimBanner.at}><small>Eliminated</small><strong>{m.elimBanner.name}</strong></div>
      )}
      {c.prompt && m.phase !== 'ended' && c.alive && (
        <div className="pickup-prompt"><kbd>E</kbd>{c.promptVerb} <b style={c.promptColor ? { color: c.promptColor } : undefined}>{c.prompt}</b></div>
      )}
      {(c.reloading > 0 || c.using > 0) && (
        <div className="action-bar">
          <span>{c.reloading > 0 ? 'Reloading' : 'Using'}</span>
          <b>{(c.reloading || c.using).toFixed(1)}s</b>
        </div>
      )}

      {/* Knocked: bleeding out, maybe being revived */}
      {m.downed && m.phase !== 'ended' && (
        <div className="downed-panel">
          <b>{m.downed.revive > 0 ? 'Being revived' : 'Knocked!'}</b>
          <small>{m.downed.revive > 0 ? 'Stay close to your teammate' : 'Crawl to cover. A teammate can revive you.'}</small>
          <div className="downed-bar"><div style={{ width: `${m.downed.revive > 0 ? m.downed.revive : m.downed.health}%` }} className={m.downed.revive > 0 ? 'reviving' : ''} /></div>
        </div>
      )}
      {m.revivePrompt && m.phase !== 'ended' && (
        <div className="pickup-prompt revive-prompt">
          {m.revivePrompt.revive > 0
            ? <>Reviving <b>{m.revivePrompt.name}</b> <span className="revive-pct">{m.revivePrompt.revive}%</span></>
            : <><kbd>E</kbd>Revive <b>{m.revivePrompt.name}</b></>}
        </div>
      )}

      {/* Kill feed */}
      <div className="kill-feed">
        {m.feed.map((f) => (
          <div key={f.at + f.victimId} className={`feed-row ${f.mine ? 'mine' : ''}`}>
            {f.revive ? <><b>{f.killer}</b> revived <b>{f.victim}</b></>
              : f.knock ? (f.killer && f.cause !== 'storm' ? <><b>{f.killer}</b> knocked <b>{f.victim}</b></> : f.cause === 'storm' ? <><b>{f.victim}</b> was knocked by the storm</> : <><b>{f.victim}</b> was knocked</>)
              : f.killer && f.cause !== 'storm' ? <><b>{f.killer}</b> eliminated <b>{f.victim}</b></>
              : f.cause === 'storm' ? <><b>{f.victim}</b> was lost in the storm</>
              : f.cause === 'fall' ? <><b>{f.victim}</b> fell to their death</>
              : <><b>{f.victim}</b> left the match</>}
          </div>
        ))}
      </div>

      {/* Bottom centre: health & shield */}
      {c.alive && (
        <div className="vitals">
          <div className="bar shield"><i style={{ width: `${c.shield}%` }} /><span>{c.shield}</span></div>
          <div className="bar health"><i style={{ width: `${c.health}%` }} /><span>{c.health}</span></div>
        </div>
      )}

      {/* Bottom right: hotbar + ammo */}
      {c.alive && (
        <div className="hotbar-wrap">
          {held && isWeapon(held.id) && (
            <div className="ammo-count"><b>{held.mag}</b><span>/ {ammoType ? c.ammo[ammoType] : 0}</span></div>
          )}
          <div className="hotbar">
            <Slot k={keyLabel(keyFor('pickaxe'))} active={c.selected === -1} label="Pickaxe" />
            {c.slots.map((s, i) => (
              <Slot key={i} k={keyLabel(keyFor(`slot${i + 1}`))} active={c.selected === i} label={s?.name ?? ''} id={s?.id} count={s && !isWeapon(s.id) ? s.count : undefined} />
            ))}
          </div>
          <div className="ammo-stock">
            {AMMO_TYPES.map((a) => <span key={a} className={ammoType === a ? 'on' : ''}>{AMMO_LABEL[a]} <b>{c.ammo[a]}</b></span>)}
          </div>
        </div>
      )}

      {/* Out: spectating */}
      {!c.alive && !m.result && (
        <div className="spectate-bar">
          <div><small>You placed</small><strong>{ordinal(c.placement)}</strong></div>
          <div>{m.spectating ? <>Spectating <b>{m.spectating}</b></> : 'Match continues…'}</div>
          <button className="btn-cut ghost" onClick={onLeave}>Back to lobby</button>
        </div>
      )}

      {m.result && <ResultScreen m={m} onLeave={onLeave} />}
      {c.ads && c.selected >= 0 && SCOPED.has(c.slots[c.selected]?.id ?? '') && <Scope kind={c.slots[c.selected]!.id === 'dmr' ? 'dmr' : 'sniper'} />}
    </>
  );
}

function Slot({ k, active, label, id, count }: { k: string; active: boolean; label: string; id?: ItemId; count?: number }) {
  const rarity = id ? RARITY[id] : 'none';
  return (
    <div className={`slot r-${rarity} ${active ? 'active' : ''} ${label ? '' : 'empty'}`}>
      <kbd>{k}</kbd>
      <span>{label}</span>
      {count !== undefined && <em>{count}</em>}
    </div>
  );
}

const RARITY: Record<ItemId, string> = {
  pistol: 'common', smg: 'uncommon', ar: 'rare', shotgun: 'epic', sniper: 'legendary', tactical: 'rare', dmr: 'epic', lmg: 'epic', handcannon: 'legendary',
  bandage: 'uncommon', medkit: 'uncommon', shield_small: 'rare', shield_big: 'rare',
};

function ResultScreen({ m, onLeave }: { m: MatchHudData; onLeave: () => void }) {
  const r = m.result!;
  const me = r.players.find((p) => p.id === m.me);
  const won = r.winnerTeam !== null && r.winnerTeam === m.myTeam;
  const total = r.players.length;
  const rw = m.rewards;
  return (
    <div className="result-screen">
      <div className={`result-title ${won ? 'win' : ''}`}>
        <small>{won ? 'Victory' : 'Match over'}</small>
        <strong>{won ? '#1 Stormbreaker' : me ? `You placed ${ordinal(me.placement)}` : 'Match over'}</strong>
      </div>
      {me && (
        <div className="result-stats">
          <div><small>Eliminations</small><b>{me.eliminations}</b></div>
          <div><small>Damage</small><b>{me.damage}</b></div>
          <div><small>Placement</small><b>{ordinal(me.placement)} / {total}</b></div>
          <div className="xp"><small>XP earned</small><b>{rw ? `+${rw.xp.toLocaleString()}` : '…'}</b></div>
          <div className="xp"><small>Bolts</small><b>{rw ? `+${rw.bolts}` : '…'}</b></div>
        </div>
      )}
      <div className="result-table">
        {r.players.slice(0, 10).map((p) => (
          <div key={p.id} className={p.id === m.me ? 'me' : ''}>
            <span>{ordinal(p.placement)}</span><span>{p.name}</span><span>{p.eliminations} elims</span>
          </div>
        ))}
      </div>
      {rw ? (
        <div className="result-rewards">
          {rw.levelAfter > rw.levelBefore && <b className="levelup">Level up! You&apos;re now level {rw.levelAfter}</b>}
          {rw.breakdown.map(([label, v], i) => <span key={i}>{label} <i>+{v} XP</i></span>)}
          {rw.passRewards.filter((r) => r.item).map((r) => <b key={r.tier} className="unlock">Battle Pass tier {r.tier}: {COSMETIC.get(r.item!)?.name ?? r.item} unlocked</b>)}
          {rw.challengesDone.map((c) => <b key={c} className="unlock">Challenge complete: {c}</b>)}
        </div>
      ) : <p className="result-note">Saving your rewards…</p>}
      <button className="btn-cut" onClick={onLeave}>Back to lobby</button>
    </div>
  );
}

/** Rifle scope: a round lens in a black tube, posts, fine crosshairs and range marks. */
export function Scope({ kind }: { kind: 'sniper' | 'dmr' }) {
  const dots = [-4, -3, -2, -1, 1, 2, 3, 4];
  return (
    <div className={`scope2 scope2-${kind}`}>
      <svg viewBox="-100 -100 200 200" preserveAspectRatio="xMidYMid meet">
        <defs>
          <radialGradient id="lens" r="0.5">
            <stop offset="0.82" stopColor="#0b1a10" stopOpacity="0" />
            <stop offset="0.97" stopColor="#000" stopOpacity="0.55" />
            <stop offset="1" stopColor="#000" stopOpacity="0.9" />
          </radialGradient>
          <mask id="hole"><rect x="-2000" y="-100" width="4000" height="200" fill="#fff" /><circle r="80" fill="#000" /></mask>
        </defs>
        <rect x="-2000" y="-100" width="4000" height="200" fill="#000" mask="url(#hole)" />
        <circle r="80" fill="url(#lens)" />
        <circle r="80" fill="none" stroke="#1d1d1d" strokeWidth="3" />
        <circle r="78.5" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="0.6" />
        {kind === 'sniper' ? (
          <g fill="#000">
            <rect x="-80" y="-1.6" width="52" height="3.2" />
            <rect x="28" y="-1.6" width="52" height="3.2" />
            <rect x="-1.6" y="28" width="3.2" height="52" />
            <rect x="-1.6" y="-80" width="3.2" height="52" />
            <rect x="-28" y="-0.25" width="56" height="0.5" />
            <rect x="-0.25" y="-28" width="0.5" height="56" />
            {dots.map((d) => <circle key={`h${d}`} cx={d * 6} cy={0} r="0.8" />)}
            {dots.map((d) => <circle key={`v${d}`} cx={0} cy={d * 6} r="0.8" />)}
          </g>
        ) : (
          <g>
            <path d="M -80 0 H -9 M 9 0 H 80 M 0 9 V 80" stroke="#000" strokeWidth="1.2" fill="none" />
            <path d="M -6 6 L 0 0.6 L 6 6" stroke="#000" strokeWidth="1" fill="none" />
            <circle r="1.1" fill="#ff3046" />
            <circle r="2.6" fill="#ff3046" opacity="0.25" />
          </g>
        )}
      </svg>
      <div className="scope2-glint" />
    </div>
  );
}
