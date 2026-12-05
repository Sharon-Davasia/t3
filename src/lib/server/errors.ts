/** A mistake in what the person asked for; API routes turn it into a 400. */
export class InputError extends Error {}

/** Rejected or policy-denied tool/action execution; API routes turn it into a 403. */
export class AuthorizationError extends Error {
  readonly code = "AUTHORIZATION_DENIED";
  constructor(message: string, readonly approvalId?: string) {
    super(message);
    this.name = "AuthorizationError";
  }
}

/** Optimistic concurrency conflict (e.g. stale memory revision or duplicate approval decision); 409. */
export class ConflictError extends Error {
  readonly code = "CONFLICT";
  constructor(message: string, readonly currentRevision?: string) {
    super(message);
    this.name = "ConflictError";
  }
}
