import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/errors";
import { listMemoryFiles, writeScope, type MemoryScope } from "@/lib/server/memory";

const SCOPES: MemoryScope[] = ["user", "project", "decisions", "task-history"];

export async function GET() {
  return handle(async () => ({ files: listMemoryFiles() }));
}

/** Edit a shared memory file. The next run re-reads it (FR-E3). */
export async function PUT(request: Request) {
  return handle(async () => {
    const { scope, content } = await body<{ scope?: string; content?: string }>(request);
    if (!scope || !(SCOPES as string[]).includes(scope)) throw new InputError("scope must be user, project, decisions or task-history.");
    if (typeof content !== "string") throw new InputError("Provide the file content.");
    return { scope, content: writeScope(scope as MemoryScope, content) };
  });
}
