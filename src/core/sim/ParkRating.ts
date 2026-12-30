/**
 * CoasterForge — ParkRating (Milestone 6, T6.1)
 * =============================================================================
 * Pure, headless implementation of the locked `ParkRating` contract declared
 * in `src/core/types.ts`.
 *
 * Deterministic pure calculator: no `three`, DOM, wall-clock time, randomness
 * or cross-module references. `compute(factors)` sanitises every input,
 * applies the exact locked 0..999 formula, stores the result + component
 * breakdown and returns the new integer rating.
 */
import {
  PARK_RATING_BASE,
  PARK_RATING_BREAKDOWN_CAP,
  PARK_RATING_BREAKDOWN_PENALTY,
  PARK_RATING_HAPPINESS_SPAN,
  PARK_RATING_LITTER_CAP,
  PARK_RATING_LITTER_PENALTY,
  PARK_RATING_MAX,
  PARK_RATING_MIN,
  PARK_RATING_NEUTRAL_HAPPINESS,
  PARK_RATING_STAFF_BONUS,
  PARK_RATING_STAFF_CAP,
  PARK_RATING_THOUGHT_BALANCE_MAX,
  PARK_RATING_THOUGHT_WEIGHT,
  type ParkRating as ParkRatingContract,
  type ParkRatingBreakdown,
  type ParkRatingFactors,
} from '../types.ts';

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return PARK_RATING_NEUTRAL_HAPPINESS;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/** Sanitises a count: non-finite/negative → 0, else floored non-negative int. */
function sanitizeCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function neutralBreakdown(): ParkRatingBreakdown {
  return Object.freeze({
    rating: PARK_RATING_BASE,
    base: PARK_RATING_BASE,
    happinessComponent: 0,
    thoughtsComponent: 0,
    litterPenalty: 0,
    breakdownPenalty: 0,
    staffComponent: 0,
  });
}

/**
 * Deterministic pure park-rating calculator implementing `ParkRating`.
 * Construct with `new ParkRating()` (no arguments).
 */
export class ParkRating implements ParkRatingContract {
  private ratingValue = PARK_RATING_BASE;
  private breakdownValue: ParkRatingBreakdown = neutralBreakdown();

  get rating(): number {
    return this.ratingValue;
  }

  get breakdown(): ParkRatingBreakdown {
    return this.breakdownValue;
  }

  /**
   * Computes, stores and returns the clamped integer rating for `factors`.
   * Invalid/non-finite/negative values are sanitised deterministically.
   */
  compute(factors: ParkRatingFactors): number {
    const raw =
      factors !== null && typeof factors === 'object'
        ? (factors as Partial<ParkRatingFactors>)
        : {};

    const averageHappiness =
      typeof raw.averageHappiness === 'number' && Number.isFinite(raw.averageHappiness)
        ? clamp01(raw.averageHappiness)
        : PARK_RATING_NEUTRAL_HAPPINESS;

    const positive = sanitizeCount(raw.positiveThoughtCount);
    const negative = sanitizeCount(raw.negativeThoughtCount);
    const litter = sanitizeCount(raw.litterCount);
    const broken = sanitizeCount(raw.brokenRideCount);
    const staff = sanitizeCount(raw.staffCount);

    const happinessComponent = normalizeZero(
      Math.round((averageHappiness - 0.5) * PARK_RATING_HAPPINESS_SPAN),
    );
    const thoughtBalance = clamp(
      positive - negative,
      -PARK_RATING_THOUGHT_BALANCE_MAX,
      PARK_RATING_THOUGHT_BALANCE_MAX,
    );
    const thoughtsComponent = normalizeZero(thoughtBalance * PARK_RATING_THOUGHT_WEIGHT);
    const litterPenalty = clamp(litter, 0, PARK_RATING_LITTER_CAP) * PARK_RATING_LITTER_PENALTY;
    const breakdownPenalty =
      clamp(broken, 0, PARK_RATING_BREAKDOWN_CAP) * PARK_RATING_BREAKDOWN_PENALTY;
    const staffComponent = clamp(staff, 0, PARK_RATING_STAFF_CAP) * PARK_RATING_STAFF_BONUS;

    const rawRating =
      PARK_RATING_BASE +
      happinessComponent +
      thoughtsComponent -
      litterPenalty -
      breakdownPenalty +
      staffComponent;
    const rating = normalizeZero(
      clamp(Math.round(rawRating), PARK_RATING_MIN, PARK_RATING_MAX),
    );

    this.ratingValue = rating;
    this.breakdownValue = Object.freeze({
      rating,
      base: PARK_RATING_BASE,
      happinessComponent,
      thoughtsComponent,
      litterPenalty,
      breakdownPenalty,
      staffComponent,
    });
    return rating;
  }

  /** Restores the neutral initial state (rating 500, zero components). */
  reset(): void {
    this.ratingValue = PARK_RATING_BASE;
    this.breakdownValue = neutralBreakdown();
  }
}
