/** The DingTalk directory and imported employee allowlists can disagree on the
 * prefix casing. Preserve every digit and the original identity for routing.
 * Conversation IDs and other providers' opaque identifiers are case-sensitive. */
export function admissionActorSpellings(channel: string | undefined, actorId: string): string[] {
  if (channel !== "dingtalk" || !/^(?:wb|ai)[0-9]+$/i.test(actorId)) return [actorId];
  const [first, second] = actorId.toLowerCase();
  const digits = actorId.slice(2);
  return [first + second, first.toUpperCase() + second, first + second.toUpperCase(),
    first.toUpperCase() + second.toUpperCase()].map(prefix => prefix + digits);
}
