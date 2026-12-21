import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_PARTICIPANTS_PER_ROOM, validateRoomSettings } from '@bowlpick/shared';
import { InMemoryRoomRepository } from '../repository/InMemoryRoomRepository.js';
import { SocketRateLimiter } from '../socket/rateLimiter.js';
import { TurnTimerManager } from '../socket/turnTimerManager.js';
import { RoomService } from './roomService.js';
import { assignWithoutSelfDraw } from './shuffle.js';
import type { PaperSlip } from './types.js';

describe('assignWithoutSelfDraw (derangement guarantee)', () => {
  it('produces zero self-draws across 1,000 runs for 2-player and 5-player rooms', () => {
    for (const count of [2, 5]) {
      const ids = Array.from({ length: count }, (_, i) => `player-${i}`);
      const slips: PaperSlip[] = ids.map((id, i) => ({
        id: `slip-${i}`,
        authorId: id,
        text: `Gift from ${id}`,
      }));

      for (let run = 0; run < 1000; run++) {
        const assignment = assignWithoutSelfDraw(ids, slips);
        expect(assignment.size).toBe(count);
        const assignedSlipIds = new Set<string>();
        for (const pid of ids) {
          const slip = assignment.get(pid);
          expect(slip).toBeDefined();
          expect(slip!.authorId).not.toBe(pid);
          assignedSlipIds.add(slip!.id);
        }
        expect(assignedSlipIds.size).toBe(count);
      }
    }
  });
});

describe('RoomService privacy, turn-lock, auth, and bowl mixing', () => {
  function setupLockedRoom(allowSelfDraw = false) {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    const { room, credentials: hostCreds } = service.createRoom(
      'Alice',
      {
        title: 'Test Exchange',
        allowSelfDraw,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: 45,
      },
      'sock-alice'
    );

    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob');
    const { credentials: carolCreds } = service.joinRoom(room.code, 'Carol', 'sock-carol');

    service.submitSlips(room.code, hostCreds.playerToken, ['Alice Secret Wish'], hostCreds.playerId);
    service.submitSlips(room.code, bobCreds.playerToken, ['Bob Secret Wish'], bobCreds.playerId);
    service.submitSlips(room.code, carolCreds.playerToken, ['Carol Secret Wish'], carolCreds.playerId);

    service.lockBowl(room.code, hostCreds.hostToken!);

    const tokenById = new Map<string, string>([
      [hostCreds.playerId, hostCreds.playerToken],
      [bobCreds.playerId, bobCreds.playerToken],
      [carolCreds.playerId, carolCreds.playerToken],
    ]);

    return { service, room, hostCreds, bobCreds, carolCreds, tokenById };
  }

  it('never leaks other players slips, drawn assignments, or tokens in getPublicRoomState', () => {
    const { service, room, hostCreds, bobCreds, carolCreds, tokenById } = setupLockedRoom(false);

    const aliceState = service.getPublicRoomState(room, hostCreds.playerId);
    const serializedAlice = JSON.stringify(aliceState);
    expect(serializedAlice).toContain('Alice Secret Wish');
    expect(serializedAlice).not.toContain('Bob Secret Wish');
    expect(serializedAlice).not.toContain('Carol Secret Wish');
    expect(serializedAlice).not.toContain(room.hostToken);
    expect(serializedAlice).not.toContain(bobCreds.playerToken);
    expect(serializedAlice).not.toContain(carolCreds.playerToken);

    const activeId = room.activePickerId!;
    service.drawSlip(room.code, tokenById.get(activeId)!, activeId);

    const others = [hostCreds.playerId, bobCreds.playerId, carolCreds.playerId].filter(
      (id) => id !== activeId
    );
    for (const otherId of others) {
      const otherState = service.getPublicRoomState(room, otherId);
      expect(otherState.me.myDrawnSlip).toBeNull();
    }
  });

  it('rejects out-of-turn mix_bowl and draw_slip requests and prevents double draws', () => {
    const { service, room, hostCreds, bobCreds, carolCreds, tokenById } = setupLockedRoom(false);
    const activeId = room.activePickerId!;
    const activeToken = tokenById.get(activeId)!;
    const nonActiveId = [hostCreds.playerId, bobCreds.playerId, carolCreds.playerId].find(
      (id) => id !== activeId
    )!;
    const nonActiveToken = tokenById.get(nonActiveId)!;

    expect(() => service.mixBowl(room.code, nonActiveToken, nonActiveId)).toThrow(/not your turn/i);
    expect(() => service.drawSlip(room.code, nonActiveToken, nonActiveId)).toThrow(/not your turn/i);

    service.mixBowl(room.code, activeToken, activeId);
    service.drawSlip(room.code, activeToken, activeId);

    expect(() => service.drawSlip(room.code, activeToken, activeId)).toThrow(/already drawn/i);
  });

  it('maintains zero self-draws after repeated bowl shakes and completes the round', () => {
    const { service, room, tokenById } = setupLockedRoom(false);

    for (let turn = 0; turn < 3; turn++) {
      const activeId = room.activePickerId!;
      const activeToken = tokenById.get(activeId)!;
      room.lastMixedAt = 0;
      service.mixBowl(room.code, activeToken, activeId);
      service.drawSlip(room.code, activeToken, activeId);

      const picker = room.participants.get(activeId)!;
      expect(picker.drawnSlip).not.toBeNull();
      expect(picker.drawnSlip!.text).not.toBe(picker.slips[0].text);

      service.passBowl(room.code, activeToken, activeId);
    }

    expect(room.status).toBe('COMPLETED');
    expect(room.activePickerId).toBeNull();
  });

  it('validates hostToken on kick, forbids kicking host, and removes target slips', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    const { room, credentials: hostCreds } = service.createRoom(
      'Alice',
      {
        title: 'Kick Test',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: 45,
      },
      'sock-alice'
    );
    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob');
    service.submitSlips(room.code, bobCreds.playerToken, ['Bob Slip'], bobCreds.playerId);

    expect(service.getPublicRoomState(room, hostCreds.playerId).totalSlipsInBowl).toBe(1);

    expect(() =>
      service.kickParticipant(room.code, 'wrong-token', bobCreds.playerId, hostCreds.playerId)
    ).toThrow(/host token/i);

    expect(() =>
      service.kickParticipant(room.code, hostCreds.hostToken!, hostCreds.playerId, hostCreds.playerId)
    ).toThrow(/cannot kick themselves/i);

    const result = service.kickParticipant(
      room.code,
      hostCreds.hostToken!,
      bobCreds.playerId,
      hostCreds.playerId
    );
    expect(result.kickedSocketId).toBe('sock-bob');
    expect(result.kickedPlayerName).toBe('Bob');

    const updatedState = service.getPublicRoomState(room, hostCreds.playerId);
    expect(updatedState.participants).toHaveLength(1);
    expect(updatedState.totalSlipsInBowl).toBe(0);
  });

  it('supports No Timer mode (turnTimeoutSeconds: null) and in-lobby updates without starting countdowns', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    const { room, credentials: hostCreds } = service.createRoom(
      'Alice',
      {
        title: 'No Timer Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: null,
      },
      'sock-alice'
    );
    expect(room.settings.turnTimeoutSeconds).toBeNull();

    service.updateTurnTimer(room.code, hostCreds.hostToken!, 60);
    expect(room.settings.turnTimeoutSeconds).toBe(60);

    service.updateTurnTimer(room.code, hostCreds.hostToken!, null);
    expect(room.settings.turnTimeoutSeconds).toBeNull();

    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob');
    service.submitSlips(room.code, hostCreds.playerToken, ['Alice Slip'], hostCreds.playerId);
    service.submitSlips(room.code, bobCreds.playerToken, ['Bob Slip'], bobCreds.playerId);
    service.lockBowl(room.code, hostCreds.hostToken!);

    expect(room.status).toBe('DRAWING');
    expect(room.turnStartedAt).toBeNull();
  });

  it('handles non-host leaveRoom in OPEN and DRAWING states without breaking derangement', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    const { room, credentials: hostCreds } = service.createRoom(
      'Alice',
      {
        title: 'Leave Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: null,
      },
      'sock-alice'
    );
    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob');
    const { credentials: carolCreds } = service.joinRoom(room.code, 'Carol', 'sock-carol');

    service.submitSlips(room.code, bobCreds.playerToken, ['Bob Wish'], bobCreds.playerId);
    expect(service.getPublicRoomState(room, hostCreds.playerId).totalSlipsInBowl).toBe(1);

    // Non-host Bob leaves in OPEN -> player & slip removed
    const bobLeave = service.leaveRoom(room.code, bobCreds.playerToken, bobCreds.playerId);
    expect(bobLeave.roomClosed).toBe(false);
    expect(bobLeave.newHost).toBeNull();
    const afterOpenLeave = service.getPublicRoomState(room, hostCreds.playerId);
    expect(afterOpenLeave.participants.map((p) => p.displayName)).toEqual(['Alice', 'Carol']);
    expect(afterOpenLeave.totalSlipsInBowl).toBe(0);

    const { credentials: daveCreds } = service.joinRoom(room.code, 'Dave', 'sock-dave');
    service.submitSlips(room.code, hostCreds.playerToken, ['Alice Wish'], hostCreds.playerId);
    service.submitSlips(room.code, carolCreds.playerToken, ['Carol Wish'], carolCreds.playerId);
    service.submitSlips(room.code, daveCreds.playerToken, ['Dave Wish'], daveCreds.playerId);
    service.lockBowl(room.code, hostCreds.hostToken!);

    const tokenById = new Map<string, string>([
      [hostCreds.playerId, hostCreds.playerToken],
      [carolCreds.playerId, carolCreds.playerToken],
      [daveCreds.playerId, daveCreds.playerToken],
    ]);

    const nonHostActiveId =
      room.activePickerId === hostCreds.playerId ? carolCreds.playerId : room.activePickerId!;
    room.activePickerId = nonHostActiveId;
    const leavingToken = tokenById.get(nonHostActiveId)!;

    const leaveResult = service.leaveRoom(room.code, leavingToken, nonHostActiveId);
    expect(leaveResult.wasActivePicker).toBe(true);
    expect(room.participants.get(nonHostActiveId)?.hasLeft).toBe(true);
    expect(room.activePickerId).not.toBe(nonHostActiveId);
    expect(room.status).toBe('DRAWING');

    const nextPickerId = room.activePickerId!;
    service.drawSlip(room.code, tokenById.get(nextPickerId)!, nextPickerId);
    const nextPicker = room.participants.get(nextPickerId)!;
    expect(nextPicker.drawnSlip).not.toBeNull();
    expect(nextPicker.drawnSlip!.text).not.toBe(nextPicker.slips[0].text);
  });

  it('transfers host and rotates hostToken when host leaves, and deletes room when host is alone', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    const { room, credentials: aliceCreds } = service.createRoom(
      'Alice',
      {
        title: 'Host Transfer Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: null,
      },
      'sock-alice'
    );
    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob');
    const { credentials: carolCreds } = service.joinRoom(room.code, 'Carol', 'sock-carol');

    service.submitSlips(room.code, aliceCreds.playerToken, ['Alice Slip'], aliceCreds.playerId);
    const oldHostToken = aliceCreds.hostToken!;

    // Alice (host) leaves while Bob & Carol are connected -> Bob becomes host
    const hostLeave = service.leaveRoom(room.code, aliceCreds.playerToken, aliceCreds.playerId);
    expect(hostLeave.roomClosed).toBe(false);
    expect(hostLeave.newHost?.id).toBe(bobCreds.playerId);
    expect(hostLeave.newHost?.hostToken).not.toBe(oldHostToken);

    const bobView = service.getPublicRoomState(room, bobCreds.playerId);
    expect(bobView.me.isHost).toBe(true);
    expect(bobView.totalSlipsInBowl).toBe(0);
    expect(bobView.participants.map((p) => p.displayName)).toEqual(['Bob', 'Carol']);

    // Old hostToken is immediately invalidated
    expect(() =>
      service.kickParticipant(room.code, oldHostToken, carolCreds.playerId, aliceCreds.playerId)
    ).toThrow(/host token/i);

    // New hostToken works for privileged actions
    const kickRes = service.kickParticipant(
      room.code,
      hostLeave.newHost!.hostToken,
      carolCreds.playerId,
      bobCreds.playerId
    );
    expect(kickRes.kickedPlayerName).toBe('Carol');

    // Bob is now alone -> leaving deletes the room completely
    const finalLeave = service.leaveRoom(room.code, bobCreds.playerToken, bobCreds.playerId);
    expect(finalLeave.roomClosed).toBe(true);
    expect(finalLeave.room).toBeNull();
    expect(repo.getByCode(room.code)).toBeUndefined();
  });

  it('restores exact player session on reconnectRoom without duplicating participants', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    const { room } = service.createRoom(
      'Alice',
      {
        title: 'Rejoin Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: null,
      },
      'sock-alice-1'
    );
    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob-1');
    service.submitSlips(room.code, bobCreds.playerToken, ['Bob Secret'], bobCreds.playerId);
    service.markDisconnected(room.code, bobCreds.playerId, 'sock-bob-1');

    expect(room.participants.get(bobCreds.playerId)?.isConnected).toBe(false);

    const { participant } = service.reconnectRoom(
      room.code,
      bobCreds.playerToken,
      undefined,
      'sock-bob-2'
    );
    expect(participant.id).toBe(bobCreds.playerId);
    expect(participant.isConnected).toBe(true);
    expect(participant.socketId).toBe('sock-bob-2');
    expect(room.participants.size).toBe(2);

    const bobState = service.getPublicRoomState(room, bobCreds.playerId);
    expect(bobState.me.mySlips).toEqual(['Bob Secret']);
  });

  it('handles immediate submitSlips independently per player and ignores duplicate rapid drops', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    const { room, credentials: hostCreds } = service.createRoom(
      'Alice',
      {
        title: 'Immediate Drop Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: null,
      },
      'sock-alice'
    );
    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob');

    const firstDrop = service.submitSlips(
      room.code,
      hostCreds.playerToken,
      ['Alice Wish'],
      hostCreds.playerId
    );
    expect(firstDrop.addedCount).toBe(1);
    expect(firstDrop.totalSlipsInBowl).toBe(1);
    expect(firstDrop.isDuplicate).toBe(false);

    // Bob sees Alice as Ready while Bob is still Writing
    const bobView = service.getPublicRoomState(room, bobCreds.playerId);
    expect(bobView.totalSlipsInBowl).toBe(1);
    expect(bobView.participants.find((p) => p.id === hostCreds.playerId)?.hasSubmittedAll).toBe(
      true
    );
    expect(bobView.participants.find((p) => p.id === bobCreds.playerId)?.hasSubmittedAll).toBe(
      false
    );

    // Rapid duplicate submission of identical slip text is treated idempotently
    const dupDrop = service.submitSlips(
      room.code,
      hostCreds.playerToken,
      ['  Alice Wish  '],
      hostCreds.playerId
    );
    expect(dupDrop.isDuplicate).toBe(true);
    expect(dupDrop.addedCount).toBe(0);
    expect(dupDrop.totalSlipsInBowl).toBe(1);

    // Submitting a different second slip in one_each mode is rejected
    expect(() =>
      service.submitSlips(room.code, hostCreds.playerToken, ['Second Wish'], hostCreds.playerId)
    ).toThrow(/only 1 paper slip/i);
  });

  it('allows more than 5 slips per player in unlimited mode with duplicate rapid-drop guard', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    const { room, credentials: hostCreds } = service.createRoom(
      'Alice',
      {
        title: 'Unlimited Slips Bowl',
        allowSelfDraw: true,
        slipLimitMode: 'unlimited',
        turnTimeoutSeconds: null,
      },
      'sock-alice'
    );
    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob');

    for (let i = 1; i <= 7; i++) {
      const res = service.submitSlips(
        room.code,
        hostCreds.playerToken,
        [`Alice Idea ${i}`],
        hostCreds.playerId
      );
      expect(res.isDuplicate).toBe(false);
      expect(res.addedCount).toBe(1);
      expect(res.totalSlipsInBowl).toBe(i);
    }

    // Immediate identical resubmit is suppressed
    const dup = service.submitSlips(
      room.code,
      hostCreds.playerToken,
      ['Alice Idea 7'],
      hostCreds.playerId
    );
    expect(dup.isDuplicate).toBe(true);
    expect(dup.addedCount).toBe(0);
    expect(dup.totalSlipsInBowl).toBe(7);

    const bobView = service.getPublicRoomState(room, bobCreds.playerId);
    expect(bobView.totalSlipsInBowl).toBe(7);
    expect(bobView.participants.find((p) => p.id === hostCreds.playerId)?.slipsSubmittedCount).toBe(
      7
    );
    expect(bobView.participants.find((p) => p.id === hostCreds.playerId)?.hasSubmittedAll).toBe(
      true
    );

    // Can lock and draw cleanly
    service.lockBowl(room.code, hostCreds.hostToken!);
    expect(room.status).toBe('DRAWING');
    expect(room.bowlPool.length).toBe(7);
  });
});

describe('Security hardening (token auth, malformed payloads, rate limiter, caps)', () => {
  it('rejects spoofed hostToken and playerToken across privileged and player actions', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    const { room, credentials: hostCreds } = service.createRoom(
      'Alice',
      {
        title: 'Auth Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: 45,
      },
      'sock-alice'
    );
    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob');

    expect(() => service.lockBowl(room.code, 'fake-host-token')).toThrow(/host token/i);
    expect(() => service.skipTurn(room.code, 'fake-host-token')).toThrow(/host token/i);
    expect(() => service.startNewRound(room.code, 'fake-host-token')).toThrow(/host token/i);
    expect(() => service.closeRoom(room.code, 'fake-host-token')).toThrow(/host token/i);
    expect(() => service.updateTurnTimer(room.code, 'fake-host-token', 60)).toThrow(/host token/i);
    expect(() => service.submitSlips(room.code, 'fake-player-token', ['Hack'])).toThrow(
      /player token/i
    );

    // Valid tokens still work
    service.submitSlips(room.code, hostCreds.playerToken, ['Alice Slip'], hostCreds.playerId);
    service.submitSlips(room.code, bobCreds.playerToken, ['Bob Slip'], bobCreds.playerId);
    service.lockBowl(room.code, hostCreds.hostToken!);

    const activeId = room.activePickerId!;
    expect(() => service.mixBowl(room.code, 'fake-player-token', activeId)).toThrow(/player token/i);
    expect(() => service.drawSlip(room.code, 'fake-player-token', activeId)).toThrow(/player token/i);
    expect(() => service.passBowl(room.code, 'fake-player-token', activeId)).toThrow(/player token/i);
  });

  it('rejects malformed non-string payloads safely without throwing TypeErrors', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    expect(() => service.createRoom(12345, null, 'sock-1')).toThrow(/display name/i);
    expect(() => service.createRoom('Alice', { title: 999 }, 'sock-1')).toThrow(/title/i);

    const { room, credentials } = service.createRoom(
      'Alice',
      {
        title: 'Valid Bowl',
        allowSelfDraw: true,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: null,
      },
      'sock-1'
    );
    expect(() => service.joinRoom(null, 'Bob', 'sock-2')).toThrow(/room code/i);
    expect(() => service.submitSlips(room.code, credentials.playerToken, [12345])).toThrow(
      /valid text/i
    );
  });

  it('enforces MAX_PARTICIPANTS_PER_ROOM cap and SocketRateLimiter sliding windows', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    const { room } = service.createRoom(
      'Host',
      {
        title: 'Crowded Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: null,
      },
      'sock-0'
    );

    for (let i = 1; i < MAX_PARTICIPANTS_PER_ROOM; i++) {
      service.joinRoom(room.code, `P${i}`, `sock-${i}`);
    }
    expect(() => service.joinRoom(room.code, 'Overflow', 'sock-overflow')).toThrow(/maximum/i);

    const limiter = new SocketRateLimiter();
    expect(limiter.allow('sock-a', 'mix', 2, 1000, 100)).toBe(true);
    expect(limiter.allow('sock-a', 'mix', 2, 1000, 200)).toBe(true);
    expect(limiter.allow('sock-a', 'mix', 2, 1000, 300)).toBe(false);
    expect(limiter.allow('sock-a', 'mix', 2, 1000, 1200)).toBe(true);
    limiter.clearSocket('sock-a');
    expect(limiter.allow('sock-a', 'mix', 2, 1000, 1250)).toBe(true);
  });

  it('rejects non-boolean allowSelfDraw values in validateRoomSettings and createRoom', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    for (const invalidValue of ['false', 'true', 1, 0, null, undefined, {}, []]) {
      const check = validateRoomSettings({
        title: 'Strict Bool Bowl',
        allowSelfDraw: invalidValue,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: 45,
      });
      expect(check.valid).toBe(false);
      expect(check.error).toMatch(/boolean/i);

      expect(() =>
        service.createRoom(
          'Alice',
          {
            title: 'Strict Bool Bowl',
            allowSelfDraw: invalidValue,
            slipLimitMode: 'one_each',
            turnTimeoutSeconds: 45,
          },
          'sock-alice'
        )
      ).toThrow(/boolean/i);
    }

    expect(
      validateRoomSettings({
        title: 'Strict Bool Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: null,
      })
    ).toEqual({
      valid: true,
      value: {
        title: 'Strict Bool Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: null,
      },
    });

    expect(
      validateRoomSettings({
        title: 'Strict Bool Bowl',
        allowSelfDraw: true,
        slipLimitMode: 'unlimited',
        turnTimeoutSeconds: 45,
      }).valid
    ).toBe(true);
  });

  it('records new socketId before eviction, rejects stale sockets, and ignores old disconnect', () => {
    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);

    const { room, credentials: hostCreds } = service.createRoom(
      'Alice',
      {
        title: 'Ownership Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: null,
      },
      'sock-alice-1'
    );
    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob-1');

    // Reconnect Alice on a new socket while old socket id is still recorded
    const aliceReconn = service.reconnectRoom(
      room.code,
      hostCreds.playerToken,
      hostCreds.hostToken,
      'sock-alice-2'
    );
    expect(aliceReconn.previousSocketId).toBe('sock-alice-1');
    expect(aliceReconn.participant.socketId).toBe('sock-alice-2');
    expect(aliceReconn.participant.isConnected).toBe(true);

    // Delayed disconnect from old socket must NOT mark Alice disconnected
    expect(service.markDisconnected(room.code, hostCreds.playerId, 'sock-alice-1')).toBeUndefined();
    expect(room.participants.get(hostCreds.playerId)?.isConnected).toBe(true);
    expect(room.participants.get(hostCreds.playerId)?.socketId).toBe('sock-alice-2');

    // Stale socket is rejected for both player and host actions
    expect(() =>
      service.submitSlips(
        room.code,
        hostCreds.playerToken,
        ['Alice Slip'],
        hostCreds.playerId,
        'sock-alice-1'
      )
    ).toThrow(/socket session/i);
    expect(() =>
      service.updateTurnTimer(room.code, hostCreds.hostToken!, 60, 'sock-alice-1')
    ).toThrow(/socket session/i);
    expect(() =>
      service.kickParticipant(
        room.code,
        hostCreds.hostToken!,
        bobCreds.playerId,
        hostCreds.playerId,
        'sock-alice-1'
      )
    ).toThrow(/socket session/i);

    // Active socket succeeds
    service.submitSlips(
      room.code,
      hostCreds.playerToken,
      ['Alice Slip'],
      hostCreds.playerId,
      'sock-alice-2'
    );
    service.submitSlips(
      room.code,
      bobCreds.playerToken,
      ['Bob Slip'],
      bobCreds.playerId,
      'sock-bob-1'
    );
    expect(() => service.lockBowl(room.code, hostCreds.hostToken!, 'sock-alice-1')).toThrow(
      /socket session/i
    );
    service.lockBowl(room.code, hostCreds.hostToken!, 'sock-alice-2');

    // Reconnect Bob so sock-bob-1 becomes stale during DRAWING
    const bobReconn = service.reconnectRoom(
      room.code,
      bobCreds.playerToken,
      undefined,
      'sock-bob-2'
    );
    expect(bobReconn.previousSocketId).toBe('sock-bob-1');
    expect(bobReconn.participant.socketId).toBe('sock-bob-2');

    const activeId = room.activePickerId!;
    const activeToken = activeId === hostCreds.playerId ? hostCreds.playerToken : bobCreds.playerToken;
    const staleSocket = activeId === hostCreds.playerId ? 'sock-alice-1' : 'sock-bob-1';
    const liveSocket = activeId === hostCreds.playerId ? 'sock-alice-2' : 'sock-bob-2';

    expect(
      service.validateBowlDrag(room.code, activeToken, { dx: 0.5, dy: 0, tilt: 0.2, isDragging: true }, activeId, staleSocket)
    ).toBeNull();
    expect(() => service.mixBowl(room.code, activeToken, activeId, staleSocket)).toThrow(
      /socket session/i
    );
    expect(() => service.drawSlip(room.code, activeToken, activeId, staleSocket)).toThrow(
      /socket session/i
    );
    expect(() => service.passBowl(room.code, activeToken, activeId, staleSocket)).toThrow(
      /socket session/i
    );
    expect(() => service.leaveRoom(room.code, activeToken, activeId, staleSocket)).toThrow(
      /socket session/i
    );

    // Live socket works cleanly
    expect(
      service.validateBowlDrag(room.code, activeToken, { dx: 0.5, dy: 0, tilt: 0.2, isDragging: true }, activeId, liveSocket)
    ).not.toBeNull();
    service.mixBowl(room.code, activeToken, activeId, liveSocket);
    service.drawSlip(room.code, activeToken, activeId, liveSocket);
    service.passBowl(room.code, activeToken, activeId, liveSocket);
    expect(() => service.skipTurn(room.code, hostCreds.hostToken!, 'sock-alice-1')).toThrow(
      /socket session/i
    );
    expect(() => service.closeRoom(room.code, hostCreds.hostToken!, 'sock-alice-1')).toThrow(
      /socket session/i
    );
  });
});

describe('TurnTimerManager & handleTurnTimeout enforcement', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('advances activePickerId on timeout and clears old timeout cleanly when a turn ends early', () => {
    vi.useFakeTimers();

    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);
    const timerManager = new TurnTimerManager();

    const { room, credentials: hostCreds } = service.createRoom(
      'Alice',
      {
        title: 'Timer Enforcement Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: 30,
      },
      'sock-alice'
    );
    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob');
    const { credentials: carolCreds } = service.joinRoom(room.code, 'Carol', 'sock-carol');

    service.submitSlips(room.code, hostCreds.playerToken, ['Alice Slip'], hostCreds.playerId);
    service.submitSlips(room.code, bobCreds.playerToken, ['Bob Slip'], bobCreds.playerId);
    service.submitSlips(room.code, carolCreds.playerToken, ['Carol Slip'], carolCreds.playerId);
    service.lockBowl(room.code, hostCreds.hostToken!);

    const tokenById = new Map<string, string>([
      [hostCreds.playerId, hostCreds.playerToken],
      [bobCreds.playerId, bobCreds.playerToken],
      [carolCreds.playerId, carolCreds.playerToken],
    ]);

    const firstPickerId = room.activePickerId!;
    let timeoutCount = 0;

    const schedule = () => {
      timerManager.syncRoomTimer(room, (code, expectedPickerId) => {
        const result = service.handleTurnTimeout(code, expectedPickerId);
        if (result) {
          timeoutCount += 1;
          schedule();
        }
      });
    };

    schedule();
    expect(timerManager.hasActiveTimer(room.code)).toBe(true);

    vi.advanceTimersByTime(30_000);
    expect(timeoutCount).toBe(1);
    const secondPickerId = room.activePickerId!;
    expect(secondPickerId).not.toBe(firstPickerId);
    expect(timerManager.hasActiveTimer(room.code)).toBe(true);

    vi.advanceTimersByTime(10_000);
    const secondToken = tokenById.get(secondPickerId)!;
    service.drawSlip(room.code, secondToken, secondPickerId);
    service.passBowl(room.code, secondToken, secondPickerId);
    const thirdPickerId = room.activePickerId!;
    expect(thirdPickerId).not.toBe(secondPickerId);
    schedule();

    vi.advanceTimersByTime(20_000);
    expect(timeoutCount).toBe(1);
    expect(room.activePickerId).toBe(thirdPickerId);

    vi.advanceTimersByTime(10_000);
    expect(timeoutCount).toBe(2);

    timerManager.clearAll();
  });

  it('never schedules a timeout when turnTimeoutSeconds is null (No Timer mode)', () => {
    vi.useFakeTimers();

    const repo = new InMemoryRoomRepository();
    const service = new RoomService(repo);
    const timerManager = new TurnTimerManager();

    const { room, credentials: hostCreds } = service.createRoom(
      'Alice',
      {
        title: 'Unlimited Bowl',
        allowSelfDraw: false,
        slipLimitMode: 'one_each',
        turnTimeoutSeconds: null,
      },
      'sock-alice'
    );
    const { credentials: bobCreds } = service.joinRoom(room.code, 'Bob', 'sock-bob');
    service.submitSlips(room.code, hostCreds.playerToken, ['Alice Slip'], hostCreds.playerId);
    service.submitSlips(room.code, bobCreds.playerToken, ['Bob Slip'], bobCreds.playerId);
    service.lockBowl(room.code, hostCreds.hostToken!);

    const firstPickerId = room.activePickerId!;
    let expired = false;
    timerManager.syncRoomTimer(room, () => {
      expired = true;
    });

    expect(timerManager.hasActiveTimer(room.code)).toBe(false);
    vi.advanceTimersByTime(600_000);
    expect(expired).toBe(false);
    expect(room.activePickerId).toBe(firstPickerId);

    timerManager.clearAll();
  });
});
