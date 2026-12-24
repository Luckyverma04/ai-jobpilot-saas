import { COHORT_TOTAL_ROUNDING } from '@jobpilot/shared';

/** Cohort totals arrive rounded down, so they are shown as lower bounds. */
export function formatCohortTotal(value: number): string {
  return value === 0 ? `Under ${COHORT_TOTAL_ROUNDING}` : `${value}+`;
}
