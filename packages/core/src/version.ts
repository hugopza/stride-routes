/** Version of the deterministic engines (code). Bump on any behavioural change. */
export const ENGINE_VERSION = '0.6.2';
/** Version of the default rule parameters. */
export const RULES_VERSION = '0.6.0';
/**
 * Earlier versions that build the same plan from the same inputs: their plans need no rebuild.
 * 0.3.3 only changed how a reported pain is followed and closed (SAFE-001). 0.4.0 only adds
 * safety: `replan` applies it to the plan that already exists. 0.5.0 builds different plans: every
 * earlier one is rebuilt once and loads as it is until then. 0.6.0 changes easy
 * pace, and with it the distances: a 0.5.0 plan is rebuilt once too, with its past and marks kept.
 * 0.6.1 only changes plans built with strength sessions in the seven days before their start (a
 * rebuild in the middle of a week): the gym templates done there are not repeated first, and no
 * seven days hold more sessions than the week asks for. Runs are the same. A 0.6.0 plan is rebuilt
 * once for it, so a gym session repeated after a mid-week rebuild is corrected without waiting.
 * 0.6.2: a run missed or done a day late no longer lowers the seven-day cap (HEUR-018): the cap
 * compares with the best seven days in a row of the four weeks before. When it has to trim, easy
 * running (a whole easy run included) gives way before the work of a key session. Plans after such
 * a week change: a 0.6.1 plan is rebuilt once.
 */
export const SAME_PLAN_VERSIONS: readonly string[] = [];
