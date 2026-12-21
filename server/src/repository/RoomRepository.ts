import type { Room } from '../domain/types.js';

export interface RoomRepository {
  getByCode(code: string): Room | undefined;
  save(room: Room): void;
  delete(code: string): void;
  listAll(): Room[];
}
