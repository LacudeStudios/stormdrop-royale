import { Client, type Room } from '@colyseus/sdk';
import { MSG, QUEUE_ROOM } from '@stormdrop/shared';
import { token } from './account.ts';
import { playerName, SEAT_KEY, serverUrl } from './NetSession.ts';

export type GameMode = 'solo' | 'duos' | 'trios' | 'squads';
export const GAME_MODES: { id: GameMode; label: string; size: number }[] = [
  { id: 'solo', label: 'Solo', size: 1 },
  { id: 'duos', label: 'Duos', size: 2 },
  { id: 'trios', label: 'Trios', size: 3 },
  { id: 'squads', label: 'Squads', size: 4 },
];

export interface SearchStatus {
  state: 'connecting' | 'searching' | 'found' | 'cancelled' | 'error';
  mode: GameMode;
  elapsed: number;
  searching: number;
  reason?: string;
}

/**
 * Matchmaking from the browser: join the queue for a mode, show the server's status,
 * and when a match is found keep its seat reservation for NetSession to use. The
 * server decides everything (who plays with whom, when bots fill in).
 */
export class Matchmaker {
  private room: Room | null = null;
  private stopped = false;

  constructor(private readonly onStatus: (s: SearchStatus) => void, private readonly onFound: () => void) {}

  async start(mode: GameMode, party?: { id: string; size: number; fill?: boolean }): Promise<void> {
    this.onStatus({ state: 'connecting', mode, elapsed: 0, searching: 0 });
    try {
      const room = await new Client(serverUrl()).joinOrCreate(QUEUE_ROOM, {
        mode, name: playerName(), group: party?.id, groupSize: party?.size, fill: party?.fill !== false, token: token() ?? undefined,
      });
      if (this.stopped) {
        void room.leave();
        return;
      }
      this.room = room;
      room.onMessage(MSG.queue, (s: SearchStatus & { seat?: unknown }) => {
        if (s.state === 'found' && s.seat) {
          sessionStorage.setItem(SEAT_KEY, JSON.stringify(s.seat));
          this.onStatus({ ...s, mode });
          void room.leave();
          this.onFound();
          return;
        }
        this.onStatus({ ...s, mode });
      });
      room.onLeave(() => {
        if (!this.stopped) this.room = null;
      });
    } catch (e) {
      console.warn('[matchmaking]', e);
      this.onStatus({ state: 'error', mode, elapsed: 0, searching: 0, reason: 'Could not reach the game server.' });
    }
  }

  /** Leave the queue quietly (the lobby already stopped the party's search). */
  leave(): void {
    this.stopped = true;
    void this.room?.leave();
    this.room = null;
  }

  /** Stop searching (the server takes the whole party out of the queue). */
  cancel(): void {
    this.stopped = true;
    if (this.room) {
      this.room.send(MSG.cancel);
      void this.room.leave();
      this.room = null;
    }
  }
}
