/**
 * Plan safety checks for previews: delegated to core `validatePlan`.
 *
 * The only web-side logic left is presentation: grouping violations and
 * deciding what blocks "Aplicar". Errors introduced by a change block it;
 * pre-existing errors are not blamed on the change (computed in
 * `engine.previewAdaptation`). Warnings and infos are shown, never block.
 */
import type { ValidationResult, Violation } from "@stride/core";

export type { Violation };

export interface PreviewChecks {
  blocking: Violation[];
  warnings: Violation[];
  blockedBySafety: string[];
}

/** `warnings` defaults to the validator's; a preview may add errors it shows as warnings (see `previewAdaptation`). */
export function previewChecks(validation: ValidationResult, introducedErrors: Violation[], warnings: Violation[] = validation.warnings): PreviewChecks {
  return {
    blocking: introducedErrors,
    warnings,
    blockedBySafety: validation.blockedBySafety,
  };
}

/** A preview can be applied only with no introduced errors and nothing blocked by safety. */
export function canApply(checks: PreviewChecks, hasChanges: boolean): boolean {
  return hasChanges && checks.blocking.length === 0 && checks.blockedBySafety.length === 0;
}

/** Calm Catalan text for a violation (core messages are already Catalan). */
export function violationText(v: Violation): string {
  return v.explanation && v.explanation !== v.message ? `${v.message} ${v.explanation}` : v.message;
}
