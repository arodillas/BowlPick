import type { Room } from '../domain/types.js';

export class TurnTimerManager {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  clear(roomCode: string): void {
    const existing = this.timers.get(roomCode);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(roomCode);
    }
  }

  clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }

  hasActiveTimer(roomCode: string): boolean {
    return this.timers.has(roomCode);
  }

  syncRoomTimer(
    room: Room,
    onExpire: (roomCode: string, expectedPickerId: string) => void
  ): void {
    // Always clear any previous timer for this room so stale timeouts can never survive
    this.clear(room.code);

    if (
      room.status !== 'DRAWING' ||
      !room.activePickerId ||
      room.settings.turnTimeoutSeconds === null ||
      room.settings.turnTimeoutSeconds <= 0 ||
      room.turnStartedAt === null
    ) {
      return;
    }

    const expectedPickerId = room.activePickerId;
    const deadlineMs = room.turnStartedAt + room.settings.turnTimeoutSeconds * 1000;
    const delayMs = Math.max(0, deadlineMs - Date.now());

    const timer = setTimeout(() => {
      this.timers.delete(room.code);
      onExpire(room.code, expectedPickerId);
    }, delayMs);

    timer.unref?.();
    this.timers.set(room.code, timer);
  }
}
