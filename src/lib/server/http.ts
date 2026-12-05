import { AuthorizationError, ConflictError, InputError } from "./errors";
import { boot } from "./service";

/** Run a route body after boot; typed domain errors map to semantic HTTP statuses. */
export async function handle(fn: () => Promise<unknown>): Promise<Response> {
  try {
    await boot();
    const result = await fn();
    if (result instanceof Response) return result;
    return Response.json(result ?? { ok: true });
  } catch (error) {
    if (error instanceof InputError) return Response.json({ error: error.message }, { status: 400 });
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message, code: error.code, approvalId: error.approvalId }, { status: 403 });
    }
    if (error instanceof ConflictError) {
      return Response.json({ error: error.message, code: error.code, currentRevision: error.currentRevision }, { status: 409 });
    }
    console.error("[nexora]", error);
    const message = error instanceof Error ? error.message : "Something went wrong.";
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function body<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new InputError("Expected a JSON body.");
  }
}

export const conversationParam = (raw: string) => decodeURIComponent(raw);
