export const DEFAULT_PIN_KEYWORDS = [
  '不要', '别', '必须', '一定', '禁止', '不得', '不能', '切记', '记住', '约束',
  'must', 'never', 'do not', "don't", 'always', 'remember', 'constraint', 'require',
]

export const DEFAULT_MEMFOLD_OPTIONS = Object.freeze({
  recallPageChars: 6000,
  searchTopK: 8,
  pinKeywords: Object.freeze([...DEFAULT_PIN_KEYWORDS]),
  pinLastUserMessages: 1,
})

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyStringArray(value, name) {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`memfold.${name} must be an array of strings`)
  }
  return [...value]
}

/** Validate the `memfold` config section and fill defaults; unknown keys are rejected. */
export function normalizeMemfoldOptions(raw) {
  if (raw === undefined) return { ...DEFAULT_MEMFOLD_OPTIONS, pinKeywords: [...DEFAULT_PIN_KEYWORDS] }
  if (!isRecord(raw)) throw new Error('memfold must be an object')
  const allowed = new Set(['recallPageChars', 'searchTopK', 'pinKeywords', 'pinLastUserMessages'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) throw new Error(`memfold: unknown key "${key}"`)
  }
  const recallPageChars = raw.recallPageChars ?? DEFAULT_MEMFOLD_OPTIONS.recallPageChars
  if (!Number.isInteger(recallPageChars) || recallPageChars < 200) {
    throw new Error('memfold.recallPageChars must be an integer >= 200')
  }
  const searchTopK = raw.searchTopK ?? DEFAULT_MEMFOLD_OPTIONS.searchTopK
  if (!Number.isInteger(searchTopK) || searchTopK < 1) {
    throw new Error('memfold.searchTopK must be a positive integer')
  }
  const pinKeywords = raw.pinKeywords === undefined
    ? [...DEFAULT_PIN_KEYWORDS]
    : nonEmptyStringArray(raw.pinKeywords, 'pinKeywords')
  const pinLastUserMessages = raw.pinLastUserMessages ?? DEFAULT_MEMFOLD_OPTIONS.pinLastUserMessages
  if (!Number.isInteger(pinLastUserMessages) || pinLastUserMessages < 0) {
    throw new Error('memfold.pinLastUserMessages must be a non-negative integer')
  }
  return { recallPageChars, searchTopK, pinKeywords, pinLastUserMessages }
}
