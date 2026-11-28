/**
 * Preview identities: fm:<slot>:<id>. Shared by the shim (decode), the runner
 * (client-side identify), and the app's server-side code (encode the slot into the identity).
 */
export const IDENTITY_PREFIX = "fm";

const PATTERN = /^fm:(slot_\d+):(.+)$/;

export interface PreviewIdentity {
  slotId: string;
  userId: string;
}

export function encodePreviewIdentity(slotId: string, userId: string): string {
  if (!/^slot_\d+$/.test(slotId)) throw new Error(`invalid slot id: ${slotId}`);
  if (!userId) throw new Error("userId must be non-empty");
  return `${IDENTITY_PREFIX}:${slotId}:${userId}`;
}

export function decodePreviewIdentity(identifier: string): PreviewIdentity | null {
  const m = PATTERN.exec(identifier);
  return m ? { slotId: m[1]!, userId: m[2]! } : null;
}

export function isPreviewIdentity(identifier: string): boolean {
  return PATTERN.test(identifier);
}
