// Per-file typing sync for the Review tab. The page sends the user's typing to the extension with sequence numbers
// and the extension acknowledges each one. An update from the extension may only be put into the editor when no
// typing is waiting to be sent and every sent edit has been acknowledged; otherwise it would overwrite the user's
// typing. Pure: no DOM, no Monaco.

/** Tracks unsent typing, the last sequence number sent, and the last one the extension acknowledged. */
export class FileSync {
  /** Sequence number of the last edit sent to the extension. */
  private sent = 0;
  /** Last sequence number the extension has applied. */
  private ack = 0;
  /** Typing not sent yet (waiting for the batch timer). */
  private unsent = false;

  /** The user typed: the text now differs from what was last sent. */
  localChange(): void {
    this.unsent = true;
  }

  /** The user's text is being sent now. Returns the new sequence number (1, 2, …) and clears unsent. */
  takeSend(): number {
    this.unsent = false;
    this.sent++;
    return this.sent;
  }

  /** Records the update's ack. Returns true when the page may put the update's text into the editor. */
  accept(update: { ack: number }): boolean {
    this.ack = update.ack;
    return !this.unsent && this.ack >= this.sent;
  }

  /** True while typing is unsent or not yet acknowledged (this file's pills are disabled while busy). */
  get busy(): boolean {
    return this.unsent || this.ack < this.sent;
  }
}
