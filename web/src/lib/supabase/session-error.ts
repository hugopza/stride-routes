/**
 * The session is there but cannot be checked now: no connection, or the server does not answer.
 * It is not a sign-out. `userId` is the account of the stored session, to find its own copy.
 */
export class SessionUnavailableError extends Error {
  constructor(readonly userId: string | null) {
    super("session-unavailable");
    this.name = "SessionUnavailableError";
  }
}
