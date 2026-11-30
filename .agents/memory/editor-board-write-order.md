---
name: Editor and board write ordering
description: Whole-set autosaves and board assignments must preserve user action order across editor lifetimes.
---

Coordinate whole-property autosaves with chip/card assignments on the board, even
after the editor closes. Keep board writes paused until outstanding saves finish
and their fresh read projection arrives; unfinished invalid drafts also need
resolution before a board whole-set write can safely proceed.
The reverse direction matters too: wait for a board assignment's projection
before opening an editor or building another whole-card payload, and keep that
barrier after a failed refresh until a later successful read.

**Why:** A company transaction lock serializes database execution, not user action
order. A queued old whole-set save can land after a newer board assignment and
silently restore an old team. Likewise, an old rejected request must not revert
the state belonging to a newer queued correction.

**How to apply:** When changing Snow planning write controls, preserve coordination
across close/reopen and board interactions, gate stale-projection writes, and make
failure rollback revision-aware. Verify delayed-response cases against both the
displayed draft and the accepted payload, not merely the last response status.
