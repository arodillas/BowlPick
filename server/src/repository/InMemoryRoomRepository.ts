import { ROOM_INACTIVITY_TTL_MS } from '@bowlpick/shared';
import type { Room } from '../domain/types.js';
import type { RoomRepository } from './RoomRepository.js';

export class InMemoryRoomRepository implements RoomRepository {
  private readonly rooms = new Map<string, Room>();

  getByCode(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  save(room: Room): void {
    this.rooms.set(room.code, room);
  }

  delete(code: string): void {
    this.rooms.delete(code);
  }

  listAll(): Room[] {
    return Array.from(this.rooms.values());
  }

  /**
   * Removes rooms that have been inactive for longer than ROOM_INACTIVITY_TTL_MS.
   */
  purgeExpired(now = Date.now()): string[] {
    const expired: string[] = [];
    for (const [code, room] of this.rooms.entries()) {
      if (now - room.lastActivityAt > ROOM_INACTIVITY_TTL_MS) {
        this.rooms.delete(code);
        expired.push(code);
      }
    }
    return expired;
  }
}
