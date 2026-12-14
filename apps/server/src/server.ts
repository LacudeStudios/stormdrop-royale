import { defineRoom, defineServer } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { LOBBY_ROOM, QUEUE_ROOM, ROOM_NAME } from '@stormdrop/shared';
import type { Accounts } from './accounts/Accounts.ts';
import { mountAccountApi } from './accounts/http.ts';
import { LobbyRoom } from './lobby/LobbyRoom.ts';
import { QueueRoom } from './matchmaking/QueueRoom.ts';
import { IslandRoom } from './rooms/IslandRoom.ts';

/**
 * Build the Colyseus server (separate from index.ts so tests can start one).
 * With `accounts`, it also serves the account API (/api) and the lobby (parties),
 * and matches save progression.
 */
export function createGameServer(opts: { dev: boolean; warmupSeconds?: number | null; accounts?: Accounts | null; allowOrigin?: string }) {
  const accounts = opts.accounts ?? null;
  return defineServer({
    transport: new WebSocketTransport(),
    gracefullyShutdown: false, // index.ts handles signals itself
    express: accounts ? (app) => mountAccountApi(app, accounts, { allowOrigin: opts.allowOrigin }) : undefined,
    rooms: {
      [ROOM_NAME]: defineRoom(IslandRoom, { dev: opts.dev, warmupSeconds: opts.warmupSeconds, accounts }),
      // One queue per mode; matches it makes get the same dev/warm-up settings.
      [QUEUE_ROOM]: defineRoom(QueueRoom, { accounts, match: { dev: opts.dev, warmupSeconds: 15, accounts } }).filterBy(['mode']),
      ...(accounts ? { [LOBBY_ROOM]: defineRoom(LobbyRoom, { accounts }) } : {}),
    },
  });
}
