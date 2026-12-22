import type { ModelUsage } from '../model/events.js';

export enum BudgetStopReason {
  STEPS = 'steps',
  TIME = 'time',
  TOKENS = 'tokens',
  COST = 'cost',
  UNKNOWN_USAGE = 'unknown_usage',
}

export class BudgetError extends Error {
  constructor(public readonly code: BudgetStopReason) {
    super(`Run budget stopped: ${code}`);
    this.name = 'BudgetError';
  }
}

export interface RunBudget {
  maxSteps: number;
  maxElapsedMs?: number;
  maxTokens?: number;
  maxCostMicros?: number;
  priceMicrosPerToken?: { input: number; output: number };
}

function requireCount(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError('Budget values must be nonnegative safe integers');
  }
}

function knownCount(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

export class BudgetManager {
  private steps = 0;
  private tokens: number | undefined = 0;
  private costMicros: number | undefined;
  private pending = false;
  private readonly startedAt: number;
  private readonly limits: RunBudget;

  constructor(
    limits: RunBudget,
    private readonly now = () => performance.now(),
  ) {
    this.limits = {
      ...limits,
      ...(limits.priceMicrosPerToken && {
        priceMicrosPerToken: { ...limits.priceMicrosPerToken },
      }),
    };
    requireCount(limits.maxSteps);

    for (const value of [
      limits.maxElapsedMs,
      limits.maxTokens,
      limits.maxCostMicros,
    ]) {
      if (value !== undefined) {
        requireCount(value);
      }
    }

    const price = limits.priceMicrosPerToken;

    if (price) {
      requireCount(price.input);
      requireCount(price.output);
      this.costMicros = 0;
    } else if (limits.maxCostMicros !== undefined) {
      throw new RangeError('A cost limit requires explicit token prices');
    }

    if (
      limits.maxElapsedMs !== undefined &&
      limits.maxElapsedMs > 2_147_483_647
    ) {
      throw new RangeError('Elapsed limit exceeds the timer range');
    }

    this.startedAt = now();
  }

  get snapshot() {
    return {
      steps: this.steps,
      elapsedMs: this.now() - this.startedAt,
      tokens: this.tokens,
      costMicros: this.costMicros,
    };
  }

  admit(estimate: {
    input: number;
    output: number;
  }): BudgetStopReason | undefined {
    if (this.pending) {
      throw new Error('The previous request is unsettled');
    }
    requireCount(estimate.input);
    requireCount(estimate.output);

    const {
      maxSteps,
      maxElapsedMs,
      maxTokens,
      maxCostMicros,
      priceMicrosPerToken,
    } = this.limits;

    if (this.steps >= maxSteps) {
      return BudgetStopReason.STEPS;
    }
    if (maxElapsedMs !== undefined && this.snapshot.elapsedMs >= maxElapsedMs) {
      return BudgetStopReason.TIME;
    }
    if (maxTokens !== undefined) {
      if (this.tokens === undefined) {
        return BudgetStopReason.UNKNOWN_USAGE;
      }
      if (this.tokens + estimate.input + estimate.output > maxTokens) {
        return BudgetStopReason.TOKENS;
      }
    }
    if (maxCostMicros !== undefined && priceMicrosPerToken) {
      if (this.costMicros === undefined) {
        return BudgetStopReason.UNKNOWN_USAGE;
      }
      const estimated =
        estimate.input * priceMicrosPerToken.input +
        estimate.output * priceMicrosPerToken.output;
      if (this.costMicros + estimated > maxCostMicros) {
        return BudgetStopReason.COST;
      }
    }
    this.steps++;
    this.pending = true;
    return undefined;
  }

  exceeded(): BudgetStopReason | undefined {
    const { maxTokens, maxCostMicros, maxElapsedMs } = this.limits;
    if (maxElapsedMs !== undefined && this.snapshot.elapsedMs >= maxElapsedMs) {
      return BudgetStopReason.TIME;
    }
    if (maxTokens !== undefined) {
      if (this.tokens === undefined) {
        return BudgetStopReason.UNKNOWN_USAGE;
      }
      if (this.tokens > maxTokens) {
        return BudgetStopReason.TOKENS;
      }
    }
    if (maxCostMicros !== undefined) {
      if (this.costMicros === undefined) {
        return BudgetStopReason.UNKNOWN_USAGE;
      }
      if (this.costMicros > maxCostMicros) {
        return BudgetStopReason.COST;
      }
    }
    return undefined;
  }

  settle({ inputTokens, outputTokens }: ModelUsage): void {
    if (!this.pending) {
      throw new Error('No admitted request to settle');
    }
    this.pending = false;
    if (!knownCount(inputTokens) || !knownCount(outputTokens)) {
      this.tokens = undefined;
      this.costMicros = undefined;
      return;
    }
    if (this.tokens !== undefined) {
      const total = this.tokens + inputTokens + outputTokens;
      this.tokens = knownCount(total) ? total : undefined;
    }
    const price = this.limits.priceMicrosPerToken;
    if (price && this.costMicros !== undefined) {
      const total =
        this.costMicros +
        inputTokens * price.input +
        outputTokens * price.output;
      this.costMicros = knownCount(total) ? total : undefined;
    }
  }
}
