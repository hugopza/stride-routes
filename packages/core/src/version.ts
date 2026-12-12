/** Version of the deterministic engines (code). Bump on any behavioural change. */
export const ENGINE_VERSION = '0.3.3';
/** Version of the default rule parameters. */
export const RULES_VERSION = '0.3.3';
/**
 * Earlier versions that build the same plan from the same inputs: their plans need no rebuild.
 * 0.3.3 only changed how a reported pain is followed and closed (SAFE-001).
 */
export const SAME_PLAN_VERSIONS: readonly string[] = ['0.3.2'];
