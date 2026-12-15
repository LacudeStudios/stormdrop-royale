import { sound, type Volumes } from '../game/audio/Sound.ts';
import { usePortrait } from './portraits.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  COSMETIC, COSMETICS, FRIENDLY_TEAMS, PARTY_MAX, QUEUE_PARTY_MAX, WRAP_IDS, encodeLook, levelFor, passTier,
  type Cosmetic, type PartyPrivacy, type PartySummary, type PartyView,
} from '@stormdrop/shared';
import { api, ApiError, ensureAccount, type LobbyData, type Profile } from '../net/account.ts';
import { LobbyClient } from '../net/LobbyClient.ts';
import { GAME_MODES, type GameMode, type SearchStatus } from '../net/Matchmaker.ts';
import type { QualityLevel } from '../game/quality.ts';
import { CONTROLS, Credit, Logo } from './PauseMenu.tsx';
import { KEY_ACTIONS, canon, keyFor, keyLabel, onKeysChanged, resetKeys, setKey } from '../game/keybinds.ts';

type Tab = 'lobby' | 'pass' | 'shop' | 'locker' | 'profile' | 'settings';
const TABS: [Tab, string][] = [
  ['lobby', 'Lobby'], ['pass', 'Battle Pass'], ['shop', 'Item Shop'], ['locker', 'Locker'], ['profile', 'Career'], ['settings', 'Settings'],
];
const PRIVACY_LABEL: Record<PartyPrivacy, string> = { public: 'Public', friends: 'Friends only', private: 'Private' };

interface Props {
  /** Stand these looks on the island (lineup); null hides it. */
  onLineup: (looks: string[] | null) => void;
  /** Play this emote clip on your character in the lineup. */
  onEmote: (clip: string) => void;
  onPractice: () => void;
  quality: QualityLevel;
  onQuality: (q: QualityLevel) => void;
}

/**
 * The main lobby. Your party stays connected (LobbyClient) whichever tab is open, so
 * moving between the shop, locker and the rest never drops you from it. All numbers
 * here (Bolts, XP, ownership) come from the server and every action is checked there.
 */
export function Lobby({ onLineup, onEmote, onPractice, quality, onQuality }: Props) {
  const [tab, setTab] = useState<Tab>('lobby');
  const [data, setData] = useState<LobbyData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [party, setParty] = useState<PartyView | null>(null);
  const [list, setList] = useState<PartySummary[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [search, setSearch] = useState<SearchStatus | null>(null);
  const [offline, setOffline] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  /** Seconds spent waiting for a sleeping server to wake (null: not waiting). */
  const [waking, setWaking] = useState<number | null>(null);
  const lobby = useRef<LobbyClient | null>(null);

  const say = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => setToast((t) => (t === text ? null : t)), 4000);
  }, []);

  const reload = useCallback(async () => {
    try {
      setData(await api.me());
    } catch (e) {
      say(e instanceof Error ? e.message : 'Could not refresh.');
    }
  }, [say]);

  // Sign in (guest on first visit), then join the lobby.
  useEffect(() => {
    let lc: LobbyClient | null = null;
    let gone = false;
    // A sleeping free server takes up to a minute to wake: keep trying (about 2 minutes),
    // telling the player what's happening, before giving up.
    const started = Date.now();
    const signIn = async (): Promise<LobbyData> => {
      for (;;) {
        try {
          return await ensureAccount();
        } catch (e) {
          const waking = e instanceof ApiError && (e.status === 0 || e.status >= 500);
          if (!waking || gone || Date.now() - started > 120_000) throw e;
          setWaking(Math.round((Date.now() - started) / 1000));
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    };
    signIn().then((d) => {
      if (gone) return;
      setData(d);
      lc = new LobbyClient({ party: setParty, list: setList, notice: say, search: setSearch, offline: setOffline });
      lobby.current = lc;
      void lc.connect();
    }).catch((e: unknown) => {
      if (!gone) setLoadError(e instanceof Error ? e.message : 'Could not reach the game server.');
    });
    return () => {
      gone = true;
      lc?.close();
      lobby.current = null;
    };
  }, [say]);

  const profile = data?.profile ?? null;
  // Emote in the lobby with your equipped emote (button or the emote key).
  const emoteNow = useCallback(() => {
    const id = profile?.loadout.emote;
    onEmote((id && COSMETIC.get(id)?.clip) || 'dance');
  }, [profile, onEmote]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (canon(e.code) === 'KeyB' && !e.repeat) emoteNow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [emoteNow]);
  const me = party?.members.find((m) => m.id === profile?.id);
  const isLeader = !!me?.leader;

  // The lineup: you in the middle, your party around you. A shop/locker preview swaps your look.
  const lineup = useMemo(() => {
    if (!party || !profile) return null;
    const mine = party.members.find((m) => m.id === profile.id);
    const others = party.members.filter((m) => m.id !== profile.id).map((m) => m.look);
    // The island lineup shows up to 8 (you and the first 7 others).
    return [preview ?? mine?.look ?? '', ...others.slice(0, 7)].filter(Boolean);
  }, [party, profile, preview]);
  useEffect(() => {
    onLineup(lineup && lineup.length ? lineup : null);
  }, [lineup, onLineup]);
  useEffect(() => () => onLineup(null), [onLineup]);

  const updateProfile = useCallback((p: Profile) => {
    setData((d) => (d ? { ...d, profile: p } : d));
    lobby.current?.refresh();
  }, []);

  if (loadError) {
    return (
      <div className="overlay center">
        <div className="loading">
          <Logo />
          <div className="notice">{loadError} Make sure the game server is running, then refresh.</div>
          <button className="link-button" onClick={onPractice}>Play the practice island offline</button>
        </div>
      </div>
    );
  }
  if (!data || !profile) {
    return (
      <div className="overlay center">
        <div className="loading">
          <Logo />
          {waking === null ? (
            <div className="loading-row"><span>Signing in…</span></div>
          ) : (
            <div>
              <div className="loading-row"><span>Waking up the game server…</span><b>{waking}s</b></div>
              <div className="loading-bar"><div style={{ width: `${Math.min(100, (waking / 60) * 100)}%` }} /></div>
              <p className="fine">The server sleeps when nobody is playing. It usually takes 30–60 seconds to start.</p>
            </div>
          )}
          <Credit />
        </div>
      </div>
    );
  }

  const lvl = levelFor(profile.xp);
  const searching = search && search.state !== 'cancelled' && search.state !== 'error';

  return (
    <div className="lobby">
      <header className="lobby-top">
        <div className="lobby-brand"><span>STORMDROP</span><em>ROYALE</em></div>
        <nav className="lobby-tabs">
          {TABS.map(([id, label]) => (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => { setTab(id); setPreview(null); }}>{label}</button>
          ))}
        </nav>
        <div className="lobby-wallet">
          <div className="lvl" title={`${lvl.into} / ${lvl.need} XP to the next level`}>
            <small>Level</small><b>{lvl.level}</b>
            <i style={{ width: `${Math.round((lvl.into / lvl.need) * 100)}%` }} />
          </div>
          <div className="bolts" title="Bolts: earned by playing and from challenges"><b>{profile.bolts.toLocaleString()}</b><small>Bolts</small></div>
          <FullscreenButton />
          <div className="who"><b>{profile.username}</b><small>{profile.guest ? 'Guest account' : 'Signed in'}</small></div>
        </div>
      </header>

      {offline && <div className="lobby-banner">Lost connection to the lobby. Reconnecting…</div>}
      {toast && <div className="lobby-toast">{toast}</div>}

      <main className={`lobby-body tab-${tab}`}>
        {tab === 'lobby' && (
          <LobbyTab party={party} list={list} me={profile.id} isLeader={isLeader} search={search} searching={!!searching}
            lobby={lobby.current} data={data} onPractice={onPractice} />
        )}
        {tab === 'pass' && <PassTab data={data} />}
        {tab === 'shop' && <ShopTab data={data} onProfile={updateProfile} onPreview={setPreview} say={say} />}
        {tab === 'locker' && <LockerTab profile={profile} onProfile={updateProfile} onPreview={setPreview} say={say} />}
        {tab === 'profile' && <CareerTab data={data} onChanged={reload} say={say} />}
        {tab === 'settings' && <SettingsTab quality={quality} onQuality={onQuality} onProfile={updateProfile} say={say} />}
      </main>
      <footer className="lobby-footer">
        <button className="lobby-emote" onClick={emoteNow}><kbd>{keyLabel(keyFor('emote'))}</kbd>Emote</button>
        <span>In a match:</span>
        <span><kbd>E</kbd>Pick up</span>
        <span><kbd>Tab</kbd>Inventory</span>
        <span><kbd>B</kbd>Emote</span>
        <span className="sp" />
        <span>Stormdrop Royale · Lacude Studios</span>
      </footer>
    </div>
  );
}

// --------------------------------------------------------------------------- Lobby tab

function LobbyTab({ party, list, me, isLeader, search, searching, lobby, data, onPractice }: {
  party: PartyView | null; list: PartySummary[]; me: string; isLeader: boolean;
  search: SearchStatus | null; searching: boolean; lobby: LobbyClient | null; data: LobbyData; onPractice: () => void;
}) {
  const [code, setCode] = useState('');
  const [showBrowse, setShowBrowse] = useState(false);
  const mine = party?.members.find((m) => m.id === me);
  const busy = party?.status !== 'idle';
  const tooBig = !party?.friendly && party ? party.members.length > (GAME_MODES.find((m) => m.id === party.mode)?.size ?? 1) : false;

  useEffect(() => {
    if (!showBrowse || !lobby) return;
    lobby.browse();
    const t = setInterval(() => lobby.browse(), 4000);
    return () => clearInterval(t);
  }, [showBrowse, lobby]);

  return (
    <>
      <section className="lobby-left">
        <div className="panel cut">
          <h2>Party {party && <span className="party-size">{party.members.length}/{PARTY_MAX}</span>}</h2>
          {!party ? <p className="fine">Joining the lobby…</p> : (
            <>
              <ul className="party-list">
                {party.members.map((m) => (
                  <li key={m.id} className={`${m.id === me ? 'me' : ''} ${m.connected ? '' : 'away'}`}>
                    <span className="avatar" style={{ background: avatarColor(m.look) }}>{m.name.slice(0, 1).toUpperCase()}</span>
                    <span className="pname">
                      <b>{m.name}{m.leader && <i className="crown" title="Party leader">LEADER</i>}</b>
                      <small>Level {m.level}{m.connected ? '' : ' · reconnecting…'}</small>
                    </span>
                    {party.friendly && (
                      <span className={`team-chip t${m.team}`}>Team {m.team + 1}</span>
                    )}
                    <span className={`ready ${m.ready ? 'on' : ''}`}>{m.leader ? '' : m.ready ? 'Ready' : 'Not ready'}</span>
                    {isLeader && m.id !== me && !busy && <button className="mini danger" onClick={() => lobby?.kick(m.id)} title="Remove from party">Remove</button>}
                  </li>
                ))}
              </ul>

              <div className="party-row">
                <span className="label">Privacy</span>
                <div className="segmented small">
                  {(['public', 'friends', 'private'] as const).map((p) => (
                    <button key={p} className={party.privacy === p ? 'active' : ''} disabled={!isLeader} onClick={() => lobby?.privacy(p)}>
                      <span>{PRIVACY_LABEL[p]}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="party-row">
                <span className="label">Party code</span>
                <code className="party-code">{party.code}</code>
                <button className="mini" onClick={() => void navigator.clipboard?.writeText(party.code)}>Copy</button>
              </div>

              <div className="party-actions">
                {party.members.length > 1 && <button className="mini" disabled={busy} onClick={() => lobby?.leave()}>Leave party</button>}
                <button className="mini" disabled={busy} onClick={() => setShowBrowse((v) => !v)}>{showBrowse ? 'Hide parties' : 'Find a party'}</button>
              </div>
              <form className="join-code" onSubmit={(e) => { e.preventDefault(); if (code.trim()) lobby?.joinCode(code.trim()); setCode(''); }}>
                <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 6))} placeholder="Enter a party code" aria-label="Party code" disabled={busy} />
                <button className="mini" disabled={busy || code.trim().length < 6}>Join</button>
              </form>
            </>
          )}
        </div>

        {showBrowse && (
          <div className="panel cut browse">
            <h2>Open parties</h2>
            {list.length === 0 ? (
              <p className="fine">
                No public or friends-only parties with room right now. Testing with two players on one computer? Tabs of the
                same browser share one account, so open the second player in another browser or a private/incognito window.
              </p>
            ) : (
              <ul className="browse-list">
                {list.map((p) => (
                  <li key={p.id}>
                    <span><b>{p.leader}&apos;s party</b><small>{p.names.join(', ')} · {GAME_MODES.find((m) => m.id === p.mode)?.label} · {PRIVACY_LABEL[p.privacy]}</small></span>
                    <span className="party-size">{p.size}/{PARTY_MAX}</span>
                    <button className="mini" onClick={() => lobby?.joinParty(p.id)}>Join</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {party?.friendly ? <TeamSelect party={party} me={me} isLeader={isLeader} busy={busy} lobby={lobby} /> : <div className="panel cut">
          <h2>Daily challenges</h2>
          <ul className="challenges">
            {data.challenges.map((c) => (
              <li key={c.id} className={c.done ? 'done' : ''}>
                <span>{c.text}</span>
                <small>{c.done ? 'Complete' : `${c.progress} / ${c.goal}`} · +{c.xp} XP · +{c.bolts} Bolts</small>
                <i style={{ width: `${Math.min(100, (c.progress / c.goal) * 100)}%` }} />
              </li>
            ))}
          </ul>
        </div>}
      </section>

      <section className="lobby-play">
        {!party?.friendly && <div className="mode-select compact" role="radiogroup" aria-label="Game mode">
          {GAME_MODES.map((m) => (
            <button key={m.id} role="radio" aria-checked={party?.mode === m.id} className={party?.mode === m.id ? 'active' : ''}
              disabled={!isLeader || busy} onClick={() => lobby?.mode(m.id as GameMode)} title={isLeader ? '' : 'The party leader picks the mode'}>
              <b>{m.label}</b><small>{m.size === 1 ? 'Just you' : `Teams of ${m.size}`}</small>
            </button>
          ))}
        </div>}
        {party && party.members.length >= 2 && (
          <div className="friendly-toggle segmented" role="radiogroup" aria-label="Match type">
            <button role="radio" aria-checked={!party.friendly} className={!party.friendly ? 'active' : ''} disabled={!isLeader || busy || party.members.length > QUEUE_PARTY_MAX}
              onClick={() => lobby?.friendly(false)} title={party.members.length > QUEUE_PARTY_MAX ? `Parties of more than ${QUEUE_PARTY_MAX} can only play friendly games` : 'Matchmaking with other players and bots'}><span>Battle royale</span></button>
            <button role="radio" aria-checked={party.friendly} className={party.friendly ? 'active' : ''} disabled={!isLeader || busy}
              onClick={() => lobby?.friendly(true)} title="A private match for just your party, on the teams you pick"><span>Friendly game</span></button>
          </div>
        )}
        {party?.friendly && <p className="fine friendly-note">Just your party, no bots, no XP. Pick teams in the Teams panel.</p>}
        {party && party.members.length >= 2 && party.mode !== 'solo' && !party.friendly && (
          <div className="fill-toggle segmented" role="radiogroup" aria-label="Fill">
            <button role="radio" aria-checked={party.fill} className={party.fill ? 'active' : ''} disabled={!isLeader || busy}
              onClick={() => lobby?.fill(true)} title={isLeader ? 'Fill empty places with other players' : 'The party leader chooses'}><span>Fill</span></button>
            <button role="radio" aria-checked={!party.fill} className={!party.fill ? 'active' : ''} disabled={!isLeader || busy}
              onClick={() => lobby?.fill(false)} title={isLeader ? 'Play with just your party' : 'The party leader chooses'}><span>No fill</span></button>
          </div>
        )}
        {tooBig && <div className="notice">Your party is too big for {party?.mode}. {isLeader ? 'Pick a bigger mode.' : 'The leader needs to pick a bigger mode.'}</div>}

        {searching || party?.status === 'searching' ? (
          <div className="search-box">
            <div>
              <small>{search?.state === 'found' ? 'Match found' : `Searching · ${GAME_MODES.find((m) => m.id === party?.mode)?.label}`}</small>
              <strong>{search?.state === 'found' ? 'Dropping in…' : `0:${String(search?.elapsed ?? 0).padStart(2, '0')}`}</strong>
              <span>{!search || search.state === 'connecting' ? 'Connecting…' : `${search.searching} searching · bots fill in after 15 s`}</span>
            </div>
            {isLeader && search?.state !== 'found' && <button className="btn-cut ghost" onClick={() => lobby?.cancel()}>Cancel</button>}
          </div>
        ) : isLeader ? (
          <button className="play-button" disabled={!party || busy || tooBig} onClick={() => lobby?.play()}>
            <span><em>Play</em><small>{party?.friendly ? 'Friendly' : GAME_MODES.find((m) => m.id === party?.mode)?.label ?? 'Solo'} · {party?.members.filter((x) => x.ready || x.leader).length ?? 1} of {party?.members.length ?? 1} ready</small></span>
          </button>
        ) : (
          <button className={`play-button ${mine?.ready ? 'is-ready' : ''}`} disabled={!party || busy} onClick={() => lobby?.ready(!mine?.ready)}>
            <span><em>{mine?.ready ? 'Ready!' : 'Ready up'}</em></span>
          </button>
        )}
        {search?.state === 'error' && <div className="notice">{search.reason}</div>}
        <button className="link-button" onClick={onPractice}>or warm up on the practice island</button>
      </section>
    </>
  );
}

// --------------------------------------------------------------------------- Battle Pass

function PassTab({ data }: { data: LobbyData }) {
  const { season, rewards } = data.pass;
  const { tier, into } = passTier(data.profile.seasonXp);
  const byTier = new Map(rewards.map((r) => [r.tier, r]));
  return (
    <section className="lobby-wide">
      <div className="pass-head">
        <div>
          <small>{season.name}</small>
          <strong>Tier {tier} <span>/ {season.tiers}</span></strong>
        </div>
        <div className="pass-progress">
          <i style={{ width: `${tier >= season.tiers ? 100 : Math.round((into / season.xpPerTier) * 100)}%` }} />
          <span>{tier >= season.tiers ? 'Pass complete!' : `${into} / ${season.xpPerTier} XP to tier ${tier + 1}`}</span>
        </div>
        <p className="fine">Free for everyone. Earn tiers with match XP and challenges; rewards unlock automatically.</p>
      </div>
      <div className="pass-track">
        {Array.from({ length: season.tiers }, (_, i) => i + 1).map((t) => {
          const r = byTier.get(t);
          const item = r?.item ? COSMETIC.get(r.item) : undefined;
          const unlocked = t <= tier;
          return (
            <div key={t} className={`pass-tier ${unlocked ? 'unlocked' : ''} ${item ? `rarity-${item.rarity}` : ''}`}>
              <small>Tier {t}</small>
              {item ? <ItemArt item={item} /> : <div className="art bolts-art">{r?.bolts ?? 0}</div>}
              <b>{item ? item.name : `${r?.bolts ?? 0} Bolts`}</b>
              <span className="state">{unlocked ? 'Unlocked' : 'Locked'}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// --------------------------------------------------------------------------- Shop

function ShopTab({ data, onProfile, onPreview, say }: {
  data: LobbyData; onProfile: (p: Profile) => void; onPreview: (look: string | null) => void; say: (t: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [left, setLeft] = useState(data.shop.refreshIn);
  useEffect(() => {
    const t = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, []);
  const items = data.shop.items.map((id) => COSMETIC.get(id)).filter((c): c is Cosmetic => !!c);
  const buy = async (c: Cosmetic) => {
    setBusy(c.id);
    try {
      const r = await api.buy(c.id);
      onProfile(r.profile);
      say(`${c.name} is yours! Equip it in the Locker.`);
    } catch (e) {
      say(e instanceof ApiError ? e.message : 'Purchase failed.');
    } finally {
      setBusy(null);
    }
  };
  const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60);
  return (
    <section className="lobby-wide">
      <div className="shop-head">
        <h1 className="display">Item Shop</h1>
        <span>New items in {h}h {String(m).padStart(2, '0')}m</span>
      </div>
      <div className="item-grid">
        {items.map((c) => {
          const owned = data.profile.owned.includes(c.id);
          return (
            <div key={c.id} className={`item-card rarity-${c.rarity}`} onMouseEnter={() => c.look && onPreview(lookFor(c, data.profile))}
              onMouseLeave={() => onPreview(null)}>
              <ItemArt item={c} />
              <div className="item-info">
                <small>{c.rarity} {c.kind === 'wrap' ? 'pickaxe wrap' : c.kind}</small>
                <b>{c.name}</b>
                <p>{c.description}</p>
              </div>
              {owned ? <span className="tape owned-tape">Owned</span> : c.rarity === 'legendary' || c.rarity === 'epic' ? <span className="tape new-tape">Hot!</span> : null}
              {owned ? null : (
                <button className="buy" disabled={busy === c.id || data.profile.bolts < (c.price ?? 0)} onClick={() => void buy(c)}>
                  {c.price?.toLocaleString()} Bolts
                </button>
              )}
            </div>
          );
        })}
      </div>
      <p className="fine">Hover over an outfit to try it on. Bolts are earned in matches, from challenges and the Battle Pass; there are no real-money purchases.</p>
    </section>
  );
}

// --------------------------------------------------------------------------- Locker

function LockerTab({ profile, onProfile, onPreview, say }: {
  profile: Profile; onProfile: (p: Profile) => void; onPreview: (look: string | null) => void; say: (t: string) => void;
}) {
  const [slot, setSlot] = useState<'skin' | 'emote' | 'wrap'>('skin');
  const owned = COSMETICS.filter((c) => c.kind === slot && profile.owned.includes(c.id));
  const equip = async (id: string) => {
    try {
      onProfile((await api.equip(slot, id)).profile);
    } catch (e) {
      say(e instanceof ApiError ? e.message : 'Could not equip that.');
    }
  };
  const equipped = profile.loadout[slot];
  return (
    <section className="lobby-locker">
      <div className="segmented">
        {(['skin', 'emote', 'wrap'] as const).map((s) => (
          <button key={s} className={slot === s ? 'active' : ''} onClick={() => setSlot(s)}>
            <span>{s === 'skin' ? 'Outfits' : s === 'emote' ? 'Emotes' : 'Pickaxe wraps'}</span>
          </button>
        ))}
      </div>
      <div className="item-grid small">
        {slot === 'skin' && (
          <button className={`item-card rarity-common ${equipped === '' ? 'equipped' : ''}`} onClick={() => void equip('')}>
            <div className="art random-art">?</div>
            <div className="item-info"><small>Default</small><b>Random recruit</b><p>A new random look every match.</p></div>
            {equipped === '' && <span className="tape equipped-tape">Equipped</span>}
          </button>
        )}
        {owned.map((c) => (
          <button key={c.id} className={`item-card rarity-${c.rarity} ${equipped === c.id ? 'equipped' : ''}`} onClick={() => void equip(c.id)}
            onMouseEnter={() => c.look && onPreview(lookFor(c, profile))} onMouseLeave={() => onPreview(null)}>
            <ItemArt item={c} />
            <div className="item-info"><small>{c.rarity}</small><b>{c.name}</b><p>{c.description}</p></div>
            {equipped === c.id && <span className="tape equipped-tape">Equipped</span>}
          </button>
        ))}
      </div>
      <p className="fine">
        {slot === 'emote' ? 'Press B in a match to play your emote; everyone nearby sees it.' :
          slot === 'wrap' ? 'Your pickaxe wrap shows in every match.' : 'Everyone in your matches sees your outfit.'}
        {' '}Buy more in the Item Shop or unlock them in the Battle Pass.
      </p>
    </section>
  );
}

// --------------------------------------------------------------------------- Career (profile, friends, sign-in)

function CareerTab({ data, onChanged, say }: { data: LobbyData; onChanged: () => void; say: (t: string) => void }) {
  const p = data.profile;
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [friend, setFriend] = useState('');
  const [mode, setMode] = useState<'save' | 'login'>(p.guest ? 'save' : 'login');
  const submit = async () => {
    try {
      if (mode === 'save') {
        await api.register(user, pass);
        say('Account saved. Sign in with it on any device.');
        onChanged();
      } else {
        await api.login(user, pass);
        location.reload();
      }
    } catch (e) {
      say(e instanceof ApiError ? e.message : 'That did not work.');
    }
  };
  const winRate = p.stats.matches ? Math.round((p.stats.wins / p.stats.matches) * 100) : 0;
  return (
    <section className="lobby-wide career">
      <div className="panel cut">
        <h2>Career</h2>
        <div className="stat-grid">
          <div><small>Matches</small><b>{p.stats.matches}</b></div>
          <div><small>Victories</small><b>{p.stats.wins}</b></div>
          <div><small>Win rate</small><b>{winRate}%</b></div>
          <div><small>Eliminations</small><b>{p.stats.eliminations}</b></div>
          <div><small>Damage</small><b>{p.stats.damage.toLocaleString()}</b></div>
          <div><small>Total XP</small><b>{p.xp.toLocaleString()}</b></div>
        </div>
        <h2>Recent matches</h2>
        {data.history.length === 0 ? <p className="fine">No matches yet. Go drop in!</p> : (
          <table className="history">
            <thead><tr><th>Mode</th><th>Place</th><th>Elims</th><th>Damage</th><th>XP</th><th>Bolts</th><th>When</th></tr></thead>
            <tbody>
              {data.history.map((h, i) => (
                <tr key={i} className={h.placement === 1 ? 'win' : ''}>
                  <td>{h.mode}</td><td>#{h.placement}<small> / {h.teams}</small></td><td>{h.eliminations}</td><td>{h.damage}</td>
                  <td>+{h.xp}</td><td>+{h.bolts}</td><td>{new Date(h.at).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="career-side">
        <div className="panel cut">
          <h2>Account</h2>
          {p.guest ? (
            <p className="fine">You&apos;re playing as a guest: your progress is saved in this browser only. Save it with a username and password to keep it everywhere.</p>
          ) : <p className="fine">Signed in as <b>{p.username}</b>.</p>}
          <div className="segmented small">
            {p.guest && <button className={mode === 'save' ? 'active' : ''} onClick={() => setMode('save')}><span>Save account</span></button>}
            <button className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}><span>{p.guest ? 'Sign in' : 'Switch account'}</span></button>
          </div>
          <form className="account-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="Username" autoComplete="username" aria-label="Username" />
            <input value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Password (8+ characters)" type="password"
              autoComplete={mode === 'save' ? 'new-password' : 'current-password'} aria-label="Password" />
            <button className="btn-cut" disabled={!user || !pass}>{mode === 'save' ? 'Save account' : 'Sign in'}</button>
          </form>
          {!p.guest && <button className="link-button" onClick={() => void api.logout().then(() => location.reload())}>Sign out</button>}
        </div>

        <div className="panel cut">
          <h2>Friends</h2>
          <p className="fine">Add someone by username. Once they add you back you&apos;re friends, and you can join each other&apos;s Friends-only parties.</p>
          <form className="join-code" onSubmit={(e) => {
            e.preventDefault();
            void api.addFriend(friend).then(() => { setFriend(''); onChanged(); }).catch((er: unknown) => say(er instanceof Error ? er.message : 'Failed.'));
          }}>
            <input value={friend} onChange={(e) => setFriend(e.target.value)} placeholder="Username" aria-label="Friend's username" />
            <button className="mini" disabled={!friend}>Add</button>
          </form>
          <ul className="friend-list">
            {data.friends.map((f) => (
              <li key={f.id}>
                <b>{f.username}</b><small>Level {f.level} · {f.mutual ? 'Friends' : 'Waiting for them to add you'}</small>
                <button className="mini" onClick={() => void api.removeFriend(f.id).then(onChanged)}>Remove</button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

// --------------------------------------------------------------------------- Settings

function SettingsTab({ quality, onQuality, onProfile, say }: {
  quality: QualityLevel; onQuality: (q: QualityLevel) => void; onProfile: (p: Profile) => void; say: (t: string) => void;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const redeem = async () => {
    if (!code.trim() || busy) return;
    setBusy(true);
    try {
      const r = await api.redeem(code);
      onProfile(r.profile);
      setCode('');
      say(`Code redeemed: +${r.bolts.toLocaleString()} Bolts!`);
    } catch (e) {
      say(e instanceof ApiError ? e.message : 'Could not redeem the code.');
    } finally {
      setBusy(false);
    }
  };
  const [vol, setVol] = useState(sound.volumes);
  const setV = (k: keyof Volumes, v: number) => {
    sound.setVolumes({ [k]: v });
    setVol(sound.volumes);
  };
  return (
    <section className="lobby-settings">
      <KeybindPanel />
      <div className="panel cut">
        <h2>Sound</h2>
        {([['master', 'Master volume'], ['music', 'Lobby music'], ['sfx', 'Sound effects']] as const).map(([k, label]) => (
          <label key={k} className="vol-row">
            <span>{label}</span>
            <input type="range" min={0} max={1} step={0.05} value={vol[k]} onChange={(e) => setV(k, Number(e.target.value))} />
            <b>{Math.round(vol[k] * 100)}%</b>
          </label>
        ))}
      </div>
      <div className="panel cut">
        <h2>Redeem a code</h2>
        <div className="join-code">
          <input value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void redeem(); }}
            placeholder="XXXX-XXXX-XXXX" maxLength={80} spellCheck={false} autoComplete="off" />
          <button className="mini" disabled={busy || !code.trim()} onClick={() => void redeem()}>{busy ? '…' : 'Redeem'}</button>
        </div>
        <p className="fine">Each code works once per account.</p>
      </div>
      <div className="panel cut">
        <h2>Graphics</h2>
        <div className="segmented">
          {(['low', 'medium', 'high'] as const).map((q) => (
            <button key={q} className={q === quality ? 'active' : ''} onClick={() => onQuality(q)}><span>{q}</span></button>
          ))}
        </div>
        <p className="fine">Low suits Chromebooks and older laptops. Changing graphics reloads the page (your party keeps your place).</p>
      </div>
      <div className="panel cut">
        <h2>Controls</h2>
        <div className="controls">
          {CONTROLS.map(([k, v]) => <div key={k} className="control-row"><kbd>{k}</kbd><span>{v}</span></div>)}
        </div>
      </div>
      <div className="panel cut">
        <h2>Credits</h2>
        <p className="fine">Developed by Lacude Studios · B.OLI</p>
        <p className="fine">Characters, outfits, animations and the bus: Quaternius (CC0).<br />
          Hot air balloon and glider: Poly by Google (CC-BY 3.0), via poly.pizza.</p>
      </div>
    </section>
  );
}

// --------------------------------------------------------------------------- helpers

/** The look a skin gives, keeping your pickaxe wrap. */
function lookFor(c: Cosmetic, p: Profile): string {
  return encodeLook({ ...c.look!, wrap: Math.max(0, WRAP_IDS.indexOf(p.loadout.wrap)) });
}

const RARITY_COLOR: Record<string, string> = { common: '#8f9bb3', uncommon: '#4fd36b', rare: '#2fa8ff', epic: '#b25cff', legendary: '#ffb21a' };

function ItemArt({ item }: { item: Cosmetic }) {
  const pic = usePortrait(item.id);
  const glyph = item.kind === 'skin' ? '◆' : item.kind === 'emote' ? '♪' : '⛏';
  return (
    <div className={`art ${pic ? 'has-pic' : ''}`} style={{ ['--tint' as string]: RARITY_COLOR[item.rarity] }}>
      {pic ? <img src={pic} alt="" draggable={false} /> : <span>{glyph}</span>}
    </div>
  );
}

function avatarColor(look: string): string {
  let h = 0;
  for (const ch of look) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 60% 45%)`;
}

/** Fill the whole screen (browsers only allow this after a click). Inside an embed, opens the game in its own tab. */
function FullscreenButton() {
  const [on, setOn] = useState(!!document.fullscreenElement);
  useEffect(() => {
    const f = () => setOn(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', f);
    return () => document.removeEventListener('fullscreenchange', f);
  }, []);
  const embedded = window.self !== window.top;
  const click = () => {
    if (embedded) {
      window.open(location.href, '_blank', 'noopener');
      return;
    }
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  };
  return (
    <button className="fullscreen-btn" onClick={click} title={embedded ? 'Open the game in its own tab' : on ? 'Exit fullscreen' : 'Fullscreen'}>
      {embedded ? 'Open full screen' : on ? 'Exit fullscreen' : 'Fullscreen'}
    </button>
  );
}

/** Settings: click an action, press a key to bind it. Esc cancels; keys already in use swap. */
function KeybindPanel() {
  const [, bump] = useState(0);
  const [listening, setListening] = useState<string | null>(null);
  useEffect(() => onKeysChanged(() => bump((n) => n + 1)), []);
  useEffect(() => {
    if (!listening) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code !== 'Escape' && e.code !== 'KeyP' && e.code !== 'KeyM') setKey(listening, e.code);
      setListening(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [listening]);
  const groups = ['Move', 'Build', 'Items', 'Other'] as const;
  return (
    <div className="panel cut keybinds">
      <h2>Controls</h2>
      <p className="fine">Click an action, then press the key you want. A key already in use swaps over. Esc cancels.</p>
      <div className="kb-groups">
        {groups.map((g) => (
          <div key={g} className="kb-group">
            <h3>{g}</h3>
            {KEY_ACTIONS.filter((a) => a.group === g).map((a) => (
              <button key={a.id} className={`kb-row ${listening === a.id ? 'listening' : ''}`} onClick={() => setListening(listening === a.id ? null : a.id)}>
                <span>{a.label}</span>
                <kbd>{listening === a.id ? 'Press a key…' : keyLabel(keyFor(a.id))}</kbd>
              </button>
            ))}
          </div>
        ))}
      </div>
      <button className="btn-cut ghost" onClick={() => resetKeys()}>Reset to defaults</button>
    </div>
  );
}

const TEAM_COLORS = ['#4cc9f0', '#ff6b6b', '#ffd166', '#7bd88f', '#c77dff', '#ff9f43', '#f78fb3', '#a0aec0'];

/**
 * Friendly game team select: one card per team. Everyone can join a team themselves; the
 * leader can also drag anyone between teams and add or remove teams. The server checks it all.
 */
function TeamSelect({ party, me, isLeader, busy, lobby }: { party: PartyView; me: string | undefined; isLeader: boolean; busy: boolean; lobby: LobbyClient | null }) {
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const teams = Array.from({ length: party.teams }, (_, t) => party.members.filter((m) => m.team === t));
  const used = teams.filter((t) => t.length > 0).length;
  const shuffle = () => {
    const ids = party.members.map((m) => m.id).sort(() => Math.random() - 0.5);
    ids.forEach((id, i) => lobby?.team(id, i % party.teams));
  };
  const canMove = (id: string) => !busy && (isLeader || id === me);
  return (
    <div className="panel cut team-select">
      <h2>Teams <span className="party-size">{used} in play</span></h2>
      <div className="team-grid">
        {teams.map((list, t) => {
          const mine = list.some((m) => m.id === me);
          return (
            <div key={t} className={`team-card ${over === t ? 'drop' : ''} ${mine ? 'mine' : ''}`} style={{ ['--tc' as string]: TEAM_COLORS[t] }}
              onDragOver={(e) => { if (drag) { e.preventDefault(); setOver(t); } }}
              onDragLeave={() => setOver((o) => (o === t ? null : o))}
              onDrop={(e) => { e.preventDefault(); if (drag) lobby?.team(drag, t); setDrag(null); setOver(null); }}>
              <header><i /><b>Team {t + 1}</b><small>{list.length}</small></header>
              <ul>
                {list.map((m) => (
                  <li key={m.id} className={m.id === me ? 'me' : ''} draggable={canMove(m.id)}
                    onDragStart={(e) => { setDrag(m.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', m.id); }}
                    onDragEnd={() => { setDrag(null); setOver(null); }}>
                    <span className="avatar" style={{ background: avatarColor(m.look) }}>{m.name.slice(0, 1).toUpperCase()}</span>
                    <span className="tname">{m.name}{m.leader && <em>Leader</em>}</span>
                  </li>
                ))}
                {list.length === 0 && <li className="empty">Empty</li>}
              </ul>
              {!mine && !busy && <button className="team-join" onClick={() => me && lobby?.team(me, t)}>Join team {t + 1}</button>}
            </div>
          );
        })}
      </div>
      {isLeader && (
        <div className="team-tools">
          <button className="mini" disabled={busy || party.teams <= 2} onClick={() => lobby?.teams(party.teams - 1)}>− Team</button>
          <button className="mini" disabled={busy || party.teams >= FRIENDLY_TEAMS} onClick={() => lobby?.teams(party.teams + 1)}>+ Team</button>
          <button className="mini" disabled={busy} onClick={shuffle}>Shuffle</button>
        </div>
      )}
      <p className="fine">{isLeader ? 'Drag players between teams, or click Join. Needs at least two teams with players.' : 'Click Join to switch team. The leader can move anyone.'}</p>
    </div>
  );
}
