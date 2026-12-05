import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { listMemoryFiles, writeScopeWithMeta, type MemoryScope } from "@/lib/server/memory";
import { readRoomMemoryMeta, writeRoomMemory } from "@/lib/server/memory-files";
import { listRooms } from "@/lib/server/db";
import { publish } from "@/lib/server/bus";

const SCOPES: MemoryScope[] = ["user", "project", "decisions", "task-history"];

export async function GET() {
  return handle(async () => {
    const rooms = await listRooms();
    const roomFiles = rooms.map((room) => ({
      roomId: room.id,
      roomName: room.name,
      ...readRoomMemoryMeta(room.id),
    }));
    return { files: listMemoryFiles(), roomFiles };
  });
}

/** Edit a shared memory file or room memory file with optional optimistic concurrency revision. */
export async function PUT(request: Request) {
  return handle(async () => {
    const { scope, roomId, content, expectedRevision } = await body<{
      scope?: string;
      roomId?: string;
      content?: string;
      expectedRevision?: string;
    }>(request);
    if (typeof content !== "string") throw new InputError("Provide the file content.");
    if (roomId) {
      const saved = writeRoomMemory(roomId, content, expectedRevision);
      publish({ type: "rooms-changed" });
      return { roomId, ...saved };
    }
    if (!scope || !(SCOPES as string[]).includes(scope)) {
      throw new InputError("scope must be user, project, decisions or task-history (or provide roomId).");
    }
    const saved = writeScopeWithMeta(scope as MemoryScope, content, expectedRevision);
    return saved;
  });
}
