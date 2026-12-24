import type { UserStatusChanged } from "@verixa/identity";

import type { CredentialUserId } from "../../domain/entities/credential.js";
import type { CredentialsUnitOfWork } from "../ports/credentials-unit-of-work.js";

/**
 * Handles a user's transition to `deleted` (from identity's `UserStatusChanged` event) by
 * invalidating their credential and outstanding tokens, so the account cannot authenticate and
 * links cannot be replayed. The two contexts communicate only through events (see
 * docs/guides/domain-events.md).
 */
export class HandleUserDeleted {
  constructor(private readonly unitOfWork: CredentialsUnitOfWork) {}

  async handle(event: UserStatusChanged): Promise<void> {
    if (event.newStatus !== "deleted") return;

    const userId = event.aggregateId as unknown as CredentialUserId;
    const now = new Date();

    await this.unitOfWork.run(async (repositories) => {
      const credential = await repositories.credentials.findByUserId(userId);
      // SSO-only and passkey-only users have no password credential, so there is nothing to revoke.
      if (!credential) return;

      // Spend every outstanding token so a retained verification or reset link cannot be replayed.
      await repositories.emailVerificationTokens.invalidateOutstandingForUser(userId, now);
      await repositories.passwordResetTokens.invalidateOutstandingForUser(userId, now);

      await repositories.credentials.save(credential.invalidateForDeletedUser(now));
    });
  }
}
