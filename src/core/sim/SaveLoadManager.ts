/**
 * CoasterForge — SaveLoadManager (Milestone 7, T7.1)
 * =============================================================================
 * Pure, headless implementation of the locked `SaveLoadManager` contract in
 * `src/core/types.ts`.
 *
 * Owns versioned JSON capture/serialization, strict bounded validation
 * (schema then semantic) and atomic hydration orchestration. Validation is
 * pure and never throws on hostile/malformed input. `applySave` validates the
 * complete payload before touching live state, captures a rollback snapshot,
 * applies the locked 15-step hydration order and restores the rollback snapshot
 * if any step unexpectedly fails.
 */
import {
  SAVE_GAME_FORMAT,
  SAVE_GAME_MAX_BYTES,
  SAVE_GAME_VERSION,
  STAFF_BREAKDOWN_CHANCE_PER_SECOND,
  type CoasterFleetSnapshot,
  type SaveLoadContext,
  type SaveLoadManager as SaveLoadManagerContract,
  type SaveLoadManagerOptions,
  type SaveLoadResult,
  type SaveParseResult,
  type SaveSerializeResult,
  type SerializedSaveGame,
} from '../types.ts';
import { utf8ByteLength, validateSerializedSave } from './SaveValidation.ts';

const MIN_MAX_BYTES = 1024;
const MAX_MAX_BYTES = 4 * 1024 * 1024;

/** Deep plain-value clone used for returned save payloads. */
function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => cloneValue(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      out[key] = cloneValue(source[key]);
    }
    return out as T;
  }
  return value;
}

/**
 * Versioned JSON save/load manager implementing `SaveLoadManager`.
 * Construct with `new SaveLoadManager(context, options?)`.
 */
export class SaveLoadManager implements SaveLoadManagerContract {
  private readonly context: SaveLoadContext;
  readonly maxBytes: number;

  constructor(context: SaveLoadContext, options?: SaveLoadManagerOptions) {
    this.context = context;
    const requested = options?.maxBytes;
    this.maxBytes =
      typeof requested === 'number' &&
      Number.isInteger(requested) &&
      requested >= MIN_MAX_BYTES &&
      requested <= MAX_MAX_BYTES
        ? requested
        : SAVE_GAME_MAX_BYTES;
  }

  // ---------------------------------------------------------------------------
  // Capture / serialize
  // ---------------------------------------------------------------------------

  capture(): SerializedSaveGame {
    const c = this.context;
    const save: SerializedSaveGame = {
      format: SAVE_GAME_FORMAT,
      version: SAVE_GAME_VERSION,
      scenario: c.scenario.exportScenarioSnapshot(),
      world: c.world.exportWorldSnapshot(),
      builder: c.builder.exportCoasterSnapshot(),
      operations: c.operations.exportOperationsSnapshot(),
      flatRides: c.flatRides.exportFlatRideSnapshot(),
      staff: c.staff.exportStaffSnapshot(),
      economy: c.economy.exportEconomySnapshot(),
      research: c.research.exportResearchSnapshot(),
      parkElapsedSeconds: c.clock.getElapsedSeconds(),
      ...(c.finance !== undefined ? { finance: c.finance.exportFinanceSnapshot() } : {}),
      ...(c.marketing !== undefined ? { marketing: c.marketing.exportMarketingSnapshot() } : {}),
      ...(c.coasterFleet !== undefined
        ? { coasters: c.coasterFleet.exportCoasterFleetSnapshot() }
        : {}),
    };
    return save;
  }

  serialize(): SaveSerializeResult {
    try {
      const save = this.capture();
      const json = JSON.stringify(save);
      if (typeof json !== 'string') {
        return {
          ok: false,
          json: null,
          error: 'schema_invalid',
          message: 'Failed to serialize save game',
        };
      }
      if (utf8ByteLength(json) > this.maxBytes) {
        return {
          ok: false,
          json: null,
          error: 'too_large',
          message: 'Save game exceeds the maximum byte size',
        };
      }
      return { ok: true, json, error: null, message: '' };
    } catch {
      return {
        ok: false,
        json: null,
        error: 'schema_invalid',
        message: 'Failed to serialize save game',
      };
    }
  }

  // ---------------------------------------------------------------------------
  // Pure validation / parsing
  // ---------------------------------------------------------------------------

  validateSave(raw: unknown): SaveParseResult {
    const result = validateSerializedSave(raw);
    return {
      ok: result.ok,
      save: result.save,
      error: result.error,
      message: result.message,
    };
  }

  parseJson(json: string): SaveParseResult {
    if (typeof json !== 'string') {
      return {
        ok: false,
        save: null,
        error: 'invalid_json',
        message: 'Save payload must be a JSON string',
      };
    }
    if (utf8ByteLength(json) > this.maxBytes) {
      return {
        ok: false,
        save: null,
        error: 'too_large',
        message: 'Save JSON exceeds the maximum byte size',
      };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return {
        ok: false,
        save: null,
        error: 'invalid_json',
        message: 'Save payload is not valid JSON',
      };
    }
    return this.validateSave(parsed);
  }

  // ---------------------------------------------------------------------------
  // Atomic apply / load
  // ---------------------------------------------------------------------------

  applySave(save: SerializedSaveGame): SaveLoadResult {
    const validation = this.validateSave(save);
    if (!validation.ok || validation.save === null) {
      return {
        ok: false,
        save: null,
        error: validation.error,
        message: validation.message,
      };
    }
    const validated = validation.save;

    let rollback: SerializedSaveGame;
    try {
      rollback = this.capture();
    } catch {
      return {
        ok: false,
        save: null,
        error: 'hydrate_failed',
        message: 'Failed to capture rollback snapshot',
      };
    }

    if (!this.hydrate(validated)) {
      this.tryRestore(rollback);
      return {
        ok: false,
        save: null,
        error: 'hydrate_failed',
        message: 'Failed to apply save game',
      };
    }
    return { ok: true, save: cloneValue(validated), error: null, message: '' };
  }

  loadJson(json: string): SaveLoadResult {
    const parsed = this.parseJson(json);
    if (!parsed.ok || parsed.save === null) {
      return {
        ok: false,
        save: null,
        error: parsed.error,
        message: parsed.message,
      };
    }
    return this.applySave(parsed.save);
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  /** Runs the locked 15-step hydration order; returns false on any failure. */
  private hydrate(save: SerializedSaveGame): boolean {
    try {
      const c = this.context;
      const fleet = c.coasterFleet;
      // 1-4. Reset live simulation managers. With a fleet, resetAll clears every
      // unit (operations/booths/track/physics) before the shared resets.
      if (fleet !== undefined) {
        fleet.resetAll();
      } else {
        c.operations.reset();
      }
      c.flatRides.reset();
      c.staff.reset({
        seed: save.staff.seed,
        autoBreakdowns: true,
        breakdownChancePerSecond: STAFF_BREAKDOWN_CHANCE_PER_SECOND,
        forcedBreakdown: null,
      });
      c.guests.reset({ seed: save.scenario.guestSeed });
      // 5. Clear builder and unload physics (fleet resetAll already did every unit).
      if (fleet === undefined) {
        c.builder.clear();
        c.physics.setCoaster(null);
      }
      // 6. Restore world map objects/terrain.
      if (!c.world.importWorldSnapshot(save.world)) return false;
      // 7-8. Restore builder chain / fleet and reload parked idle trains.
      if (fleet !== undefined) {
        const fleetSnapshot: CoasterFleetSnapshot = save.coasters ?? {
          units: [
            {
              unitId: 1,
              builder: save.builder,
              operations: save.operations,
            },
          ],
          activeUnitId: 1,
          nextUnitId: 2,
        };
        if (!fleet.importCoasterFleetSnapshot(fleetSnapshot)) return false;
      } else {
        if (!c.builder.importCoasterSnapshot(save.builder)) return false;
        c.physics.setCoaster(c.builder.getCoaster());
        c.physics.reset();
      }
      // 9-14. Restore flat rides, operations, staff, research, scenario, economy.
      if (!c.flatRides.importFlatRideSnapshot(save.flatRides)) return false;
      if (fleet === undefined) {
        if (!c.operations.importOperationsSnapshot(save.operations)) return false;
      }
      if (!c.staff.importStaffSnapshot(save.staff)) return false;
      if (!c.research.importResearchSnapshot(save.research)) return false;
      if (!c.scenario.importScenarioSnapshot(save.scenario)) return false;
      if (!c.economy.importEconomySnapshot(save.economy)) return false;
      // M9: finance/marketing immediately after economy import and before the
      // park clock. Legacy payloads reset them to defaults.
      if (c.finance !== undefined) {
        if (save.finance !== undefined) {
          if (!c.finance.importFinanceSnapshot(save.finance)) return false;
        } else {
          c.finance.resetFinance();
        }
      }
      if (c.marketing !== undefined) {
        if (save.marketing !== undefined) {
          if (!c.marketing.importMarketingSnapshot(save.marketing)) return false;
        } else {
          c.marketing.reset();
        }
      }
      // 15. Restore the app park clock.
      c.clock.setElapsedSeconds(save.parkElapsedSeconds);
      return true;
    } catch {
      return false;
    }
  }

  private tryRestore(rollback: SerializedSaveGame): void {
    try {
      this.hydrate(rollback);
    } catch {
      // Best-effort rollback; hydrate already catches internally.
    }
  }
}
