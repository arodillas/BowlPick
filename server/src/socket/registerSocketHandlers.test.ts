import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Server } from 'socket.io';
import { io as createClient, type Socket } from 'socket.io-client';
import type {
  ActionResponse,
  ClientToServerEvents,
  CreateRoomResult,
  JoinRoomResult,
  PublicRoomState,
  ServerToClientEvents,
} from '@bowlpick/shared';
import { InMemoryRoomRepository } from '../repository/InMemoryRoomRepository.js';
import { RoomService } from '../domain/roomService.js';
import { broadcastRoomState, registerSocketHandlers } from './registerSocketHandlers.js';

type TestClient = Socket<ServerToClientEvents, ClientToServerEvents>;

function connectClient(url: string): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const client: TestClient = createClient(url, {
      transports: ['websocket'],
      forceNew: true,
    });
    client.once('connect', () => resolve(client));
    client.once('connect_error', reject);
  });
}

function waitForRoomState(
  client: TestClient,
  predicate: (state: PublicRoomState) => boolean,
  timeoutMs = 3000
): Promise<PublicRoomState> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off('room_state', handler);
      reject(new Error('Timed out waiting for matching room_state event'));
    }, timeoutMs);

    const handler = (state: PublicRoomState) => {
      if (predicate(state)) {
        clearTimeout(timer);
        client.off('room_state', handler);
        resolve(state);
      }
    };

    client.on('room_state', handler);
  });
}

describe('registerSocketHandlers (3-client real-time, kick, drag, leave, rejoin)', () => {
  let httpServer: http.Server;
  let io: Server<ClientToServerEvents, ServerToClientEvents>;
  let roomService: RoomService;
  let url: string;
  let clients: TestClient[];

  beforeEach(async () => {
    clients = [];
    httpServer = http.createServer();
    io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
      cors: { origin: '*' },
    });
    const repo = new InMemoryRoomRepository();
    roomService = new RoomService(repo);
    registerSocketHandlers(io, roomService);

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const { port } = httpServer.address() as AddressInfo;
    url = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    for (const c of clients) {
      c.disconnect();
    }
    await new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
    if (httpServer.listening) {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }
  });

  it('broadcasts room_state to both host and 2nd player when a 3rd player joins in real time', async () => {
    const host = await connectClient(url);
    const p2 = await connectClient(url);
    const p3 = await connectClient(url);
    clients.push(host, p2, p3);

    const createRes = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      host.emit(
        'create_room',
        {
          hostName: 'Alice',
          settings: {
            title: '3-Tab Lobby',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: 45,
          },
        },
        resolve
      );
    });
    expect(createRes.ok).toBe(true);
    const roomCode = createRes.data!.credentials.roomCode;

    const hostSeesP2 = waitForRoomState(host, (s) => s.participants.length === 2);
    const join2Res = await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      p2.emit('join_room', { roomCode, displayName: 'Bob' }, resolve);
    });
    expect(join2Res.ok).toBe(true);
    await hostSeesP2;

    const hostSeesP3 = waitForRoomState(host, (s) => s.participants.length === 3);
    const p2SeesP3 = waitForRoomState(p2, (s) => s.participants.length === 3);

    const join3Res = await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      p3.emit('join_room', { roomCode, displayName: 'Carol' }, resolve);
    });
    expect(join3Res.ok).toBe(true);

    const [hostState, p2State] = await Promise.all([hostSeesP3, p2SeesP3]);
    expect(hostState.participants.map((p) => p.displayName)).toEqual(['Alice', 'Bob', 'Carol']);
    expect(p2State.participants.map((p) => p.displayName)).toEqual(['Alice', 'Bob', 'Carol']);
  });

  it('validates hostToken on kick, emits kicked to removed player, removes slips, and broadcasts update', async () => {
    const host = await connectClient(url);
    const p2 = await connectClient(url);
    const p3 = await connectClient(url);
    clients.push(host, p2, p3);

    const createRes = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      host.emit(
        'create_room',
        {
          hostName: 'Alice',
          settings: {
            title: 'Kick Lobby',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: 45,
          },
        },
        resolve
      );
    });
    const roomCode = createRes.data!.credentials.roomCode;
    const hostToken = createRes.data!.credentials.hostToken!;

    const join2Res = await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      p2.emit('join_room', { roomCode, displayName: 'Bob' }, resolve);
    });
    const bobId = join2Res.data!.credentials.playerId;
    const bobToken = join2Res.data!.credentials.playerToken;

    await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      p3.emit('join_room', { roomCode, displayName: 'Carol' }, resolve);
    });

    const hostSeesSlip = waitForRoomState(host, (s) => s.totalSlipsInBowl === 1);
    const slipRes = await new Promise<ActionResponse>((resolve) => {
      p2.emit('submit_slips', { roomCode, playerToken: bobToken, slips: ['Bob Secret'] }, resolve);
    });
    expect(slipRes.ok).toBe(true);
    await hostSeesSlip;

    const badKickRes = await new Promise<ActionResponse>((resolve) => {
      host.emit(
        'kick_participant',
        { roomCode, hostToken: 'bad-token', targetPlayerId: bobId },
        resolve
      );
    });
    expect(badKickRes.ok).toBe(false);
    expect(badKickRes.error).toMatch(/host token/i);

    const p2Kicked = new Promise<string>((resolve) => {
      p2.once('kicked', resolve);
    });
    const hostAfterKick = waitForRoomState(
      host,
      (s) => s.participants.length === 2 && s.totalSlipsInBowl === 0
    );
    const p3AfterKick = waitForRoomState(
      p3,
      (s) => s.participants.length === 2 && s.totalSlipsInBowl === 0
    );

    const kickRes = await new Promise<ActionResponse>((resolve) => {
      host.emit('kick_participant', { roomCode, hostToken, targetPlayerId: bobId }, resolve);
    });
    expect(kickRes.ok).toBe(true);

    const [kickedMsg, hostState, p3State] = await Promise.all([
      p2Kicked,
      hostAfterKick,
      p3AfterKick,
    ]);
    expect(kickedMsg).toMatch(/removed/i);
    expect(hostState.participants.map((p) => p.displayName)).toEqual(['Alice', 'Carol']);
    expect(p3State.participants.map((p) => p.displayName)).toEqual(['Alice', 'Carol']);
    expect(hostState.totalSlipsInBowl).toBe(0);
    expect(p3State.totalSlipsInBowl).toBe(0);
  });

  it('enforces turn lock and privacy on bowl_drag and emits shakeCount on mix_bowl', async () => {
    const alice = await connectClient(url);
    const bob = await connectClient(url);
    clients.push(alice, bob);

    const createRes = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      alice.emit(
        'create_room',
        {
          hostName: 'Alice',
          settings: {
            title: 'Drag Lobby',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: 45,
          },
        },
        resolve
      );
    });
    const roomCode = createRes.data!.credentials.roomCode;
    const aliceId = createRes.data!.credentials.playerId;
    const aliceToken = createRes.data!.credentials.playerToken;
    const hostToken = createRes.data!.credentials.hostToken!;

    const joinRes = await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      bob.emit('join_room', { roomCode, displayName: 'Bob' }, resolve);
    });
    const bobId = joinRes.data!.credentials.playerId;
    const bobToken = joinRes.data!.credentials.playerToken;

    await new Promise<ActionResponse>((resolve) => {
      alice.emit(
        'submit_slips',
        { roomCode, playerToken: aliceToken, slips: ['Alice Top Secret'] },
        resolve
      );
    });
    await new Promise<ActionResponse>((resolve) => {
      bob.emit(
        'submit_slips',
        { roomCode, playerToken: bobToken, slips: ['Bob Top Secret'] },
        resolve
      );
    });

    const lockedWait = waitForRoomState(alice, (s) => s.status === 'DRAWING');
    await new Promise<ActionResponse>((resolve) => {
      alice.emit('lock_bowl', { roomCode, hostToken }, resolve);
    });
    const lockedState = await lockedWait;
    const activeIsAlice = lockedState.activePickerId === aliceId;
    const activeClient = activeIsAlice ? alice : bob;
    const waitingClient = activeIsAlice ? bob : alice;
    const activeId = activeIsAlice ? aliceId : bobId;
    const activeToken = activeIsAlice ? aliceToken : bobToken;
    const waitingToken = activeIsAlice ? bobToken : aliceToken;

    let leakedDragFromWaiting = false;
    const waitingGuard = () => {
      leakedDragFromWaiting = true;
    };
    activeClient.on('bowl_dragged', waitingGuard);
    waitingClient.emit('bowl_drag', {
      roomCode,
      playerToken: waitingToken,
      dx: 0.8,
      dy: -0.5,
      tilt: 0.9,
      isDragging: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    activeClient.off('bowl_dragged', waitingGuard);
    expect(leakedDragFromWaiting).toBe(false);

    const receivedDrag = new Promise<Record<string, unknown>>((resolve) => {
      waitingClient.once('bowl_dragged', (ev) => resolve(ev as unknown as Record<string, unknown>));
    });
    activeClient.emit('bowl_drag', {
      roomCode,
      playerToken: activeToken,
      dx: 3.5,
      dy: -2.0,
      tilt: 5.0,
      isDragging: true,
    });
    const dragEvent = await receivedDrag;
    expect(dragEvent.pickerId).toBe(activeId);
    expect(dragEvent.dx).toBe(1);
    expect(dragEvent.dy).toBe(-1);
    expect(dragEvent.tilt).toBe(1);
    expect(dragEvent.isDragging).toBe(true);
    const serializedDrag = JSON.stringify(dragEvent);
    expect(serializedDrag).not.toContain('Alice Top Secret');
    expect(serializedDrag).not.toContain('Bob Top Secret');

    const waitingShaken = new Promise<{ shakeCount: number; pickerId: string }>((resolve) => {
      waitingClient.once('bowl_shaken', resolve);
    });
    const mixRes = await new Promise<ActionResponse>((resolve) => {
      activeClient.emit('mix_bowl', { roomCode, playerToken: activeToken }, resolve);
    });
    expect(mixRes.ok).toBe(true);
    const shakenEvent = await waitingShaken;
    expect(shakenEvent.pickerId).toBe(activeId);
    expect(shakenEvent.shakeCount).toBe(1);
  });

  it('supports leave_room in OPEN and reconnect_room on a fresh socket without duplicates', async () => {
    const host = await connectClient(url);
    const p2 = await connectClient(url);
    const p3 = await connectClient(url);
    clients.push(host, p2, p3);

    const createRes = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      host.emit(
        'create_room',
        {
          hostName: 'Alice',
          settings: {
            title: 'QOL Lobby',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: null,
          },
        },
        resolve
      );
    });
    const roomCode = createRes.data!.credentials.roomCode;

    const join2Res = await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      p2.emit('join_room', { roomCode, displayName: 'Bob' }, resolve);
    });
    const bobToken = join2Res.data!.credentials.playerToken;
    const bobId = join2Res.data!.credentials.playerId;

    await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      p3.emit('join_room', { roomCode, displayName: 'Carol' }, resolve);
    });

    await new Promise<ActionResponse>((resolve) => {
      p2.emit('submit_slips', { roomCode, playerToken: bobToken, slips: ['Bob Secret'] }, resolve);
    });

    const hostSeesOffline = waitForRoomState(
      host,
      (s) => s.participants.find((p) => p.id === bobId)?.isConnected === false
    );
    p2.disconnect();
    await hostSeesOffline;

    const p2Rejoined = await connectClient(url);
    clients.push(p2Rejoined);

    const hostSeesOnline = waitForRoomState(
      host,
      (s) =>
        s.participants.length === 3 &&
        s.participants.find((p) => p.id === bobId)?.isConnected === true
    );
    const reconnectRes = await new Promise<ActionResponse<{ roomState: PublicRoomState }>>(
      (resolve) => {
        p2Rejoined.emit('reconnect_room', { roomCode, playerToken: bobToken }, resolve);
      }
    );
    expect(reconnectRes.ok).toBe(true);
    expect(reconnectRes.data!.roomState.me.mySlips).toEqual(['Bob Secret']);
    await hostSeesOnline;

    const hostAfterLeave = waitForRoomState(
      host,
      (s) => s.participants.length === 2 && s.totalSlipsInBowl === 0
    );
    const leaveRes = await new Promise<ActionResponse>((resolve) => {
      p2Rejoined.emit('leave_room', { roomCode, playerToken: bobToken }, resolve);
    });
    expect(leaveRes.ok).toBe(true);
    const postLeaveState = await hostAfterLeave;
    expect(postLeaveState.participants.map((p) => p.displayName)).toEqual(['Alice', 'Carol']);
  });

  it('broadcasts immediate slip_dropped and Ready state to waiting players without leaking slip text', async () => {
    const alice = await connectClient(url);
    const bob = await connectClient(url);
    clients.push(alice, bob);

    const createRes = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      alice.emit(
        'create_room',
        {
          hostName: 'Alice',
          settings: {
            title: 'Live Drop Lobby',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: null,
          },
        },
        resolve
      );
    });
    const roomCode = createRes.data!.credentials.roomCode;
    const aliceId = createRes.data!.credentials.playerId;
    const aliceToken = createRes.data!.credentials.playerToken;

    const joinRes = await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      bob.emit('join_room', { roomCode, displayName: 'Bob' }, resolve);
    });
    const bobId = joinRes.data!.credentials.playerId;
    const bobToken = joinRes.data!.credentials.playerToken;

    const bobSeesDropEvent = new Promise<Record<string, unknown>>((resolve) => {
      bob.once('slip_dropped', (ev) => resolve(ev as unknown as Record<string, unknown>));
    });
    const bobSeesState = waitForRoomState(
      bob,
      (s) =>
        s.totalSlipsInBowl === 1 &&
        s.participants.find((p) => p.id === aliceId)?.hasSubmittedAll === true &&
        s.participants.find((p) => p.id === bobId)?.hasSubmittedAll === false
    );

    const drop1Res = await new Promise<ActionResponse>((resolve) => {
      alice.emit(
        'submit_slips',
        { roomCode, playerToken: aliceToken, slips: ['Alice Super Secret Gift'] },
        resolve
      );
    });
    expect(drop1Res.ok).toBe(true);

    const [dropEvent, bobState] = await Promise.all([bobSeesDropEvent, bobSeesState]);
    expect(dropEvent.playerId).toBe(aliceId);
    expect(dropEvent.playerName).toBe('Alice');
    expect(dropEvent.addedCount).toBe(1);
    expect(dropEvent.totalSlipsInBowl).toBe(1);
    expect(JSON.stringify(dropEvent)).not.toContain('Alice Super Secret Gift');
    expect(JSON.stringify(bobState)).not.toContain('Alice Super Secret Gift');

    // Duplicate rapid drop should NOT emit a second slip_dropped event
    let extraDrop = false;
    const dupGuard = () => {
      extraDrop = true;
    };
    bob.on('slip_dropped', dupGuard);
    const dupRes = await new Promise<ActionResponse>((resolve) => {
      alice.emit(
        'submit_slips',
        { roomCode, playerToken: aliceToken, slips: ['Alice Super Secret Gift'] },
        resolve
      );
    });
    expect(dupRes.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    bob.off('slip_dropped', dupGuard);
    expect(extraDrop).toBe(false);

    // Bob can still submit immediately after
    const aliceSeesBoth = waitForRoomState(alice, (s) => s.totalSlipsInBowl === 2);
    const drop2Res = await new Promise<ActionResponse>((resolve) => {
      bob.emit('submit_slips', { roomCode, playerToken: bobToken, slips: ['Bob Gift'] }, resolve);
    });
    expect(drop2Res.ok).toBe(true);
    await aliceSeesBoth;
  });

  it('broadcasts live counts when a player drops more than 5 slips in unlimited mode', async () => {
    const alice = await connectClient(url);
    const bob = await connectClient(url);
    clients.push(alice, bob);

    const createRes = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      alice.emit(
        'create_room',
        {
          hostName: 'Alice',
          settings: {
            title: 'Party Bowl',
            allowSelfDraw: true,
            slipLimitMode: 'unlimited',
            turnTimeoutSeconds: null,
          },
        },
        resolve
      );
    });
    const roomCode = createRes.data!.credentials.roomCode;
    const aliceId = createRes.data!.credentials.playerId;
    const aliceToken = createRes.data!.credentials.playerToken;

    await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      bob.emit('join_room', { roomCode, displayName: 'Bob' }, resolve);
    });

    const bobSeesSix = waitForRoomState(
      bob,
      (s) =>
        s.totalSlipsInBowl === 6 &&
        s.participants.find((p) => p.id === aliceId)?.slipsSubmittedCount === 6
    );

    for (let i = 1; i <= 6; i++) {
      const res = await new Promise<ActionResponse>((resolve) => {
        alice.emit(
          'submit_slips',
          { roomCode, playerToken: aliceToken, slips: [`Slip #${i}`] },
          resolve
        );
      });
      expect(res.ok).toBe(true);
    }

    const bobState = await bobSeesSix;
    expect(bobState.totalSlipsInBowl).toBe(6);
  });

  it('promotes next oldest connected player privately when host leaves and deletes empty room', async () => {
    const alice = await connectClient(url);
    const bob = await connectClient(url);
    const carol = await connectClient(url);
    clients.push(alice, bob, carol);

    const createRes = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      alice.emit(
        'create_room',
        {
          hostName: 'Alice',
          settings: {
            title: 'Transfer Lobby',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: null,
          },
        },
        resolve
      );
    });
    const roomCode = createRes.data!.credentials.roomCode;
    const aliceToken = createRes.data!.credentials.playerToken;
    const oldHostToken = createRes.data!.credentials.hostToken!;

    const bobJoin = await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      bob.emit('join_room', { roomCode, displayName: 'Bob' }, resolve);
    });
    const bobToken = bobJoin.data!.credentials.playerToken;

    const carolJoin = await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      carol.emit('join_room', { roomCode, displayName: 'Carol' }, resolve);
    });
    const carolId = carolJoin.data!.credentials.playerId;

    // Carol must NEVER receive host_promoted or the new hostToken
    let carolGotPromoted = false;
    const carolGuard = () => {
      carolGotPromoted = true;
    };
    carol.on('host_promoted', carolGuard);

    const bobPromoted = new Promise<{ roomCode: string; hostToken: string; message: string }>(
      (resolve) => {
        bob.once('host_promoted', resolve);
      }
    );
    const bobSeesSelfHost = waitForRoomState(
      bob,
      (s) => s.participants.length === 2 && s.me.isHost === true
    );
    const carolSeesBobHost = waitForRoomState(
      carol,
      (s) =>
        s.participants.length === 2 &&
        s.participants.find((p) => p.displayName === 'Bob')?.isHost === true
    );

    const aliceLeaveRes = await new Promise<ActionResponse>((resolve) => {
      alice.emit('leave_room', { roomCode, playerToken: aliceToken }, resolve);
    });
    expect(aliceLeaveRes.ok).toBe(true);

    const [promotedEvent, bobState, carolState] = await Promise.all([
      bobPromoted,
      bobSeesSelfHost,
      carolSeesBobHost,
    ]);
    carol.off('host_promoted', carolGuard);

    expect(carolGotPromoted).toBe(false);
    expect(promotedEvent.roomCode).toBe(roomCode);
    expect(promotedEvent.hostToken).not.toBe(oldHostToken);
    expect(bobState.me.isHost).toBe(true);
    expect(carolState.me.isHost).toBe(false);

    // Old hostToken is rejected; Bob's new hostToken succeeds
    const oldTokenKick = await new Promise<ActionResponse>((resolve) => {
      bob.emit(
        'kick_participant',
        { roomCode, hostToken: oldHostToken, targetPlayerId: carolId },
        resolve
      );
    });
    expect(oldTokenKick.ok).toBe(false);

    const newTokenKick = await new Promise<ActionResponse>((resolve) => {
      bob.emit(
        'kick_participant',
        { roomCode, hostToken: promotedEvent.hostToken, targetPlayerId: carolId },
        resolve
      );
    });
    expect(newTokenKick.ok).toBe(true);

    // Bob is now alone -> leaving deletes the room
    const lastLeave = await new Promise<ActionResponse>((resolve) => {
      bob.emit('leave_room', { roomCode, playerToken: bobToken }, resolve);
    });
    expect(lastLeave.ok).toBe(true);

    const rejoinDeleted = await new Promise<ActionResponse>((resolve) => {
      bob.emit('reconnect_room', { roomCode, playerToken: bobToken }, resolve);
    });
    expect(rejoinDeleted.ok).toBe(false);
    expect(rejoinDeleted.error).toMatch(/no longer exists/i);
  });

  it('keeps each socket subscribed to at most one room across create, join, reconnect, and broadcastRoomState', async () => {
    const hostA = await connectClient(url);
    const hostB = await connectClient(url);
    const mover = await connectClient(url);
    clients.push(hostA, hostB, mover);

    const createA = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      hostA.emit(
        'create_room',
        {
          hostName: 'HostA',
          settings: {
            title: 'Room A',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: null,
          },
        },
        resolve
      );
    });
    const roomA = createA.data!.credentials.roomCode;

    const createB = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      hostB.emit(
        'create_room',
        {
          hostName: 'HostB',
          settings: {
            title: 'Room B',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: null,
          },
        },
        resolve
      );
    });
    const roomB = createB.data!.credentials.roomCode;

    // 1. create_room leaves any previously joined room
    const moverCreate = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      mover.emit(
        'create_room',
        {
          hostName: 'MoverInit',
          settings: {
            title: 'Room M1',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: null,
          },
        },
        resolve
      );
    });
    const roomM1 = moverCreate.data!.credentials.roomCode;
    const moverM1Token = moverCreate.data!.credentials.playerToken;
    const moverServerSocket = io.sockets.sockets.get(mover.id!)!;
    expect(Array.from(moverServerSocket.rooms).sort()).toEqual([mover.id!, roomM1].sort());

    const moverCreate2 = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      mover.emit(
        'create_room',
        {
          hostName: 'MoverInit2',
          settings: {
            title: 'Room M2',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: null,
          },
        },
        resolve
      );
    });
    const roomM2 = moverCreate2.data!.credentials.roomCode;
    expect(moverServerSocket.rooms.has(roomM1)).toBe(false);
    expect(Array.from(moverServerSocket.rooms).sort()).toEqual([mover.id!, roomM2].sort());

    // 2. join_room leaves Room M2 and subscribes only to Room A
    const joinARes = await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      mover.emit('join_room', { roomCode: roomA, displayName: 'MoverA' }, resolve);
    });
    expect(joinARes.ok).toBe(true);
    const moverAToken = joinARes.data!.credentials.playerToken;
    expect(moverServerSocket.rooms.has(roomM2)).toBe(false);
    expect(Array.from(moverServerSocket.rooms).sort()).toEqual([mover.id!, roomA].sort());

    // 3. reconnect_room leaves Room A and subscribes only to Room M1
    const reconnM1 = await new Promise<ActionResponse>((resolve) => {
      mover.emit('reconnect_room', { roomCode: roomM1, playerToken: moverM1Token }, resolve);
    });
    expect(reconnM1.ok).toBe(true);
    expect(moverServerSocket.rooms.has(roomA)).toBe(false);
    expect(Array.from(moverServerSocket.rooms).sort()).toEqual([mover.id!, roomM1].sort());

    // 4. broadcastRoomState leaves any stray/previous room before joining participant's room
    const { room: roomBObj } = roomService.reconnectRoom(roomB, createB.data!.credentials.playerToken, createB.data!.credentials.hostToken, hostB.id!);
    const { room: roomAObj, participant: moverA } = roomService.reconnectRoom(roomA, moverAToken, undefined, mover.id!);
    moverServerSocket.join(roomBObj.code);
    moverServerSocket.leave(roomAObj.code);
    expect(moverServerSocket.rooms.has(roomB)).toBe(true);
    expect(moverServerSocket.rooms.has(roomM1)).toBe(true);
    expect(moverA.socketId).toBe(mover.id!);

    broadcastRoomState(io, roomService, roomAObj);
    expect(moverServerSocket.rooms.has(roomB)).toBe(false);
    expect(moverServerSocket.rooms.has(roomM1)).toBe(false);
    expect(Array.from(moverServerSocket.rooms).sort()).toEqual([mover.id!, roomA].sort());
  });

  it('rejects stale sockets after reconnect, avoids marking reconnected player offline, and spares moved sockets', async () => {
    const host = await connectClient(url);
    const bob1 = await connectClient(url);
    const bob2 = await connectClient(url);
    clients.push(host, bob1, bob2);

    const createA = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      host.emit(
        'create_room',
        {
          hostName: 'Alice',
          settings: {
            title: 'Reconnect Race A',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: null,
          },
        },
        resolve
      );
    });
    const roomA = createA.data!.credentials.roomCode;

    const bobJoin = await new Promise<ActionResponse<JoinRoomResult>>((resolve) => {
      bob1.emit('join_room', { roomCode: roomA, displayName: 'Bob' }, resolve);
    });
    const bobId = bobJoin.data!.credentials.playerId;
    const bobToken = bobJoin.data!.credentials.playerToken;

    // Bob reconnects on bob2 while bob1 is still open in roomA -> bob1 is evicted and disconnected
    const bob1Disconnected = new Promise<string>((resolve) => {
      bob1.once('disconnect', resolve);
    });
    const reconn1 = await new Promise<ActionResponse<{ roomState: PublicRoomState }>>((resolve) => {
      bob2.emit('reconnect_room', { roomCode: roomA, playerToken: bobToken }, resolve);
    });
    expect(reconn1.ok).toBe(true);
    await bob1Disconnected;

    // Give disconnect handler a tick to run; Bob must remain connected on bob2
    await new Promise((resolve) => setTimeout(resolve, 60));
    const roomAObj = roomService.getPublicRoomState(
      (roomService as unknown as { repo: InMemoryRoomRepository }).repo.getByCode(roomA)!,
      bobId
    );
    expect(roomAObj.participants.find((p) => p.id === bobId)?.isConnected).toBe(true);

    // Connect a third socket holding bobToken (not the active socket) -> must be rejected
    const imposter = await connectClient(url);
    clients.push(imposter);
    const staleSubmit = await new Promise<ActionResponse>((resolve) => {
      imposter.emit('submit_slips', { roomCode: roomA, playerToken: bobToken, slips: ['Stale'] }, resolve);
    });
    expect(staleSubmit.ok).toBe(false);
    expect(staleSubmit.error).toMatch(/socket session/i);

    // Active bob2 socket succeeds
    const bob2Submit = await new Promise<ActionResponse>((resolve) => {
      bob2.emit('submit_slips', { roomCode: roomA, playerToken: bobToken, slips: ['Bob Valid'] }, resolve);
    });
    expect(bob2Submit.ok).toBe(true);

    // Simulate a delayed disconnect from a stale socket whose data still points to roomA/bobId
    const imposterServerSocket = io.sockets.sockets.get(imposter.id!)!;
    imposterServerSocket.data.roomCode = roomA;
    imposterServerSocket.data.playerId = bobId;
    const imposterDisconnected = new Promise<string>((resolve) => {
      imposter.once('disconnect', resolve);
    });
    imposter.disconnect();
    await imposterDisconnected;
    await new Promise((resolve) => setTimeout(resolve, 60));

    const afterStaleDisconnect = roomService.getPublicRoomState(
      (roomService as unknown as { repo: InMemoryRoomRepository }).repo.getByCode(roomA)!,
      bobId
    );
    expect(afterStaleDisconnect.participants.find((p) => p.id === bobId)?.isConnected).toBe(true);

    // If previousSocketId has already moved to another room, reconnecting Bob to roomA must NOT disconnect it
    const otherRoomRes = await new Promise<ActionResponse<CreateRoomResult>>((resolve) => {
      bob2.emit(
        'create_room',
        {
          hostName: 'BobInRoomB',
          settings: {
            title: 'Room B',
            allowSelfDraw: false,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: null,
          },
        },
        resolve
      );
    });
    expect(otherRoomRes.ok).toBe(true);
    const roomB = otherRoomRes.data!.credentials.roomCode;
    // Force stale pointer on Room A's participant record to simulate race where socket moved before cleanup
    const internalRoomA = (roomService as unknown as { repo: InMemoryRoomRepository }).repo.getByCode(roomA)!;
    internalRoomA.participants.get(bobId)!.socketId = bob2.id!;

    const bob3 = await connectClient(url);
    clients.push(bob3);
    const reconnBob3 = await new Promise<ActionResponse>((resolve) => {
      bob3.emit('reconnect_room', { roomCode: roomA, playerToken: bobToken }, resolve);
    });
    expect(reconnBob3.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 60));

    // bob2 belongs to roomB now, so it must stay connected
    expect(bob2.connected).toBe(true);
    expect(io.sockets.sockets.get(bob2.id!)?.data.roomCode).toBe(roomB);
  });
});
