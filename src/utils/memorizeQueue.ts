export type RequeueStrategyType = "round_waves" | "wide_spaced";

export interface MemorizeQueueState {
  roundNumber: number;
  activeRoundIds: string[];
  cursor: number;
  nextRoundRetryIds: string[];
  deferredInRoundIds: string[];
  cleanStreakMap: Record<string, number>;
  masteredIds: string[];
  weakIds: string[];
  finished: boolean;
}

export function createMemorizeQueue(initialCardIds: string[]): MemorizeQueueState {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const id of initialCardIds) {
    if (id && !seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }
  return {
    roundNumber: 1,
    activeRoundIds: uniqueIds,
    cursor: 0,
    nextRoundRetryIds: [],
    deferredInRoundIds: [],
    cleanStreakMap: {},
    masteredIds: [],
    weakIds: [],
    finished: uniqueIds.length === 0,
  };
}

export function getCurrentQueueCardId(state: MemorizeQueueState): string | null {
  if (state.finished || state.activeRoundIds.length === 0) return null;
  return state.activeRoundIds[state.cursor] ?? null;
}

function advanceCursorOrNextRound(draft: MemorizeQueueState): MemorizeQueueState {
  if (draft.cursor + 1 < draft.activeRoundIds.length) {
    return {
      ...draft,
      cursor: draft.cursor + 1,
    };
  }
  if (draft.nextRoundRetryIds.length > 0) {
    return {
      ...draft,
      roundNumber: draft.roundNumber + 1,
      activeRoundIds: [...draft.nextRoundRetryIds],
      cursor: 0,
      nextRoundRetryIds: [],
      deferredInRoundIds: [],
    };
  }
  return {
    ...draft,
    finished: true,
  };
}

function stripIdFromTail(
  activeRoundIds: string[],
  cursor: number,
  targetId: string
): { headIncludingCursor: string[]; cleanTail: string[] } {
  const headIncludingCursor = activeRoundIds.slice(0, cursor + 1);
  const cleanTail = activeRoundIds.slice(cursor + 1).filter((id) => id !== targetId);
  return { headIncludingCursor, cleanTail };
}

function insertRetryIntoDraft(
  draft: MemorizeQueueState,
  cardId: string,
  strategy: RequeueStrategyType
): MemorizeQueueState {
  const { headIncludingCursor, cleanTail } = stripIdFromTail(
    draft.activeRoundIds,
    draft.cursor,
    cardId
  );

  if (strategy === "wide_spaced" && cleanTail.length >= 5) {
    const gap = Math.min(cleanTail.length, Math.max(6, Math.ceil(cleanTail.length * 0.55)));
    const nextTail = [...cleanTail];
    nextTail.splice(gap, 0, cardId);
    return {
      ...draft,
      activeRoundIds: [...headIncludingCursor, ...nextTail],
      nextRoundRetryIds: draft.nextRoundRetryIds.filter((id) => id !== cardId),
    };
  }

  // Default 'round_waves' (or when fewer than 5 cards remain in the current round):
  // wait until all unseen cards in the current round finish before re-testing in the next round wave!
  const nextRetryBucket = draft.nextRoundRetryIds.includes(cardId)
    ? draft.nextRoundRetryIds
    : [...draft.nextRoundRetryIds, cardId];

  return {
    ...draft,
    activeRoundIds: [...headIncludingCursor, ...cleanTail],
    nextRoundRetryIds: nextRetryBucket,
  };
}

/**
 * Called when the learner completes the active card WITHOUT using any hints
 * (typos / wrong tile clicks are allowed and never count against clean recall!).
 */
export function completeCardCleanly(
  state: MemorizeQueueState,
  cardId: string,
  options: {
    adaptiveMastery: boolean;
    masteryTarget: 1 | 2;
    requeueStrategy: RequeueStrategyType;
  }
): MemorizeQueueState {
  if (state.finished) return state;

  const { headIncludingCursor, cleanTail } = stripIdFromTail(
    state.activeRoundIds,
    state.cursor,
    cardId
  );
  const nextClean = (state.cleanStreakMap[cardId] || 0) + 1;
  const nextCleanMap = { ...state.cleanStreakMap, [cardId]: nextClean };

  let draft: MemorizeQueueState = {
    ...state,
    activeRoundIds: [...headIncludingCursor, ...cleanTail],
    nextRoundRetryIds: state.nextRoundRetryIds.filter((id) => id !== cardId),
    cleanStreakMap: nextCleanMap,
  };

  if (options.adaptiveMastery && nextClean < options.masteryTarget) {
    draft = insertRetryIntoDraft(draft, cardId, options.requeueStrategy);
  } else if (!draft.masteredIds.includes(cardId)) {
    draft = {
      ...draft,
      masteredIds: [...draft.masteredIds, cardId],
    };
  }

  return advanceCursorOrNextRound(draft);
}

/**
 * Called when the learner clicks 'I Know This' to retire a card immediately as mastered.
 */
export function markCardKnownShortcut(
  state: MemorizeQueueState,
  cardId: string
): MemorizeQueueState {
  if (state.finished) return state;

  const { headIncludingCursor, cleanTail } = stripIdFromTail(
    state.activeRoundIds,
    state.cursor,
    cardId
  );

  const nextMastered = state.masteredIds.includes(cardId)
    ? state.masteredIds
    : [...state.masteredIds, cardId];

  const draft: MemorizeQueueState = {
    ...state,
    activeRoundIds: [...headIncludingCursor, ...cleanTail],
    nextRoundRetryIds: state.nextRoundRetryIds.filter((id) => id !== cardId),
    cleanStreakMap: {
      ...state.cleanStreakMap,
      [cardId]: Math.max(2, (state.cleanStreakMap[cardId] || 0) + 1),
    },
    masteredIds: nextMastered,
  };

  return advanceCursorOrNextRound(draft);
}

/**
 * Called when the learner needed >= 1 Hint / Peek / Reveal OR exhausted numeric maxAttempts.
 */
export function recordCardNeedsRetry(
  state: MemorizeQueueState,
  cardId: string,
  options: {
    adaptiveMastery: boolean;
    requeueStrategy: RequeueStrategyType;
  }
): MemorizeQueueState {
  if (state.finished) return state;

  const nextWeak = state.weakIds.includes(cardId)
    ? state.weakIds
    : [...state.weakIds, cardId];

  const { headIncludingCursor, cleanTail } = stripIdFromTail(
    state.activeRoundIds,
    state.cursor,
    cardId
  );

  let draft: MemorizeQueueState = {
    ...state,
    activeRoundIds: [...headIncludingCursor, ...cleanTail],
    cleanStreakMap: { ...state.cleanStreakMap, [cardId]: 0 },
    weakIds: nextWeak,
  };

  if (options.adaptiveMastery) {
    draft = insertRetryIntoDraft(draft, cardId, options.requeueStrategy);
  }

  return advanceCursorOrNextRound(draft);
}

/**
 * Called when the learner clicks 'Skip for Now':
 * - Deduplicates any pending copy of cardId.
 * - Defers cardId to the VERY END of the current round (after all unseen cards).
 * - Never marks the card mastered, never increments streak, and never mutates FSRS.
 * - If cardId was already deferred once in this round (or no other cards remain), drops it cleanly.
 */
export function skipCardForNow(
  state: MemorizeQueueState,
  cardId: string
): MemorizeQueueState {
  if (state.finished) return state;

  const { headIncludingCursor, cleanTail } = stripIdFromTail(
    state.activeRoundIds,
    state.cursor,
    cardId
  );

  const alreadyDeferredOnce = state.deferredInRoundIds.includes(cardId);

  if (!alreadyDeferredOnce && cleanTail.length > 0) {
    const draft: MemorizeQueueState = {
      ...state,
      activeRoundIds: [...headIncludingCursor, ...cleanTail, cardId],
      deferredInRoundIds: [...state.deferredInRoundIds, cardId],
    };
    return advanceCursorOrNextRound(draft);
  }

  const draft: MemorizeQueueState = {
    ...state,
    activeRoundIds: [...headIncludingCursor, ...cleanTail],
  };
  return advanceCursorOrNextRound(draft);
}
