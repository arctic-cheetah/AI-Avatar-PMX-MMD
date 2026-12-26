/**
 * Wake phrase (#352): does a transcript start with "Hi Yidhari" or call "Yidhari!"?
 *
 * The transcript has already passed the STT worker's name-spelling fix, so
 * near-misses such as "Yidari" arrive as "Yidhari" and real words such as
 * "yet, hurry" or "Yiddish" never do. This matcher only reads the text; it
 * does not decide where the words go.
 *
 * A sister can be addressed by ticket number right after the name, joined by a
 * space, a hyphen or "#": "Hi Yidhari-57", "Hi Yidhari fifty-seven". A comma or
 * full stop ends the name, so "Hi Yidhari, 57 tests failed" has no address.
 */

/** Greeting words that may start a wake phrase. */
// Ohayou as base.en writes it too: "Ohayu", "Ohaiyo" (#352 F5).
const GREETING = String.raw`(?:hi|hiya|hey|hello|konnichiwa|ohai?y(?:ou|o|ō|u)(?:\s+gozaimasu)?)`;
/** Her whole name, with an optional honorific; a possessive ("Yidhari's") is not a call. */
const NAME = String.raw`y?idhari(?:[\s\-–]?(?:chan|san|sama|senpai))?`;
const NAME_END = String.raw`(?![\p{L}\p{N}'’])`;
// Whisper sometimes adds "'s" at the very end ("Hi Yidhari's."). After a greeting that is still
// a call; on its own, "Yidhari's." answers "whose?" (#361 review).
const STRAY_S = String.raw`(?:['’]s(?=[\s.,!?…]*$))?`;
const GREETED = new RegExp(String.raw`^${GREETING}[\s,.!]+${NAME}${STRAY_S}${NAME_END}`, 'iu');
const BARE = new RegExp(String.raw`^${NAME}${NAME_END}`, 'iu');
/** After her name alone, a call ends or carries on after punctuation: "Yidhari!", "Yidhari, run the tests". */
const CALL_END = /^(?:$|[,.!?…:;])/u;
/** A ticket number from 1 to 999999, not part of a time, percentage, fraction, range or decimal. */
const DIGIT_ADDRESS = /^(?:\s*#\s*|[\s\-–]+)([1-9]\d{0,5})(?![\p{L}\p{N}:/%]|[.,\-–]\d)/u;
/** One whole word: not followed by more letters or digits, or by a possessive ("ten's"). */
const WORD = /[\s\-–]+([a-z]+)(?![\p{L}\p{N}]|['’]\p{L})/iuy;
/** A spoken number joined to a word that is not a number ("twenty-first", "fifty-fifty"). */
const HYPHENATED = /^[\-–]\p{L}/u;
const REQUEST_START = /^[\s,.!?:;…—–\-"“”]+/u;
/** Whisper sometimes wraps a transcript in quotes or starts it with an ellipsis. */
const LEADING_NOISE = /^[\s"“”‘'….]+/u;
const TRAILING_QUOTES = /["“”]+$/u;
/** A leading "oh" before a greeting or her name: "Oh, hey Yidhari", "Oh, Yidhari." */
const INTERJECTION = /^oh[\s,.!]+(?=\S)/iu;

// Maps, not plain objects: "constructor" must not find Object.prototype (#355 review).
const UNITS = new Map(Object.entries({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 }));
const TEENS = new Map(Object.entries({
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
}));
const TENS = new Map(Object.entries({
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
}));
const isNumberWord = (word) => UNITS.has(word) || TEENS.has(word) || TENS.has(word);

/** The words at the start of text, each with the index just after it, joined only by spaces or hyphens. */
function leadingWords(text, limit = 6) {
  const words = [];
  WORD.lastIndex = 0;
  let match;
  while (words.length < limit && (match = WORD.exec(text))) {
    words.push({ word: match[1].toLowerCase(), end: WORD.lastIndex });
  }
  return words;
}

/**
 * Read a spoken number from 10 to 999 at the start of words ("fifty-seven",
 * "three hundred and fifty two", or "three fifty-two" as tickets are often
 * said). A lone "one" to "nine" is left alone: it is more likely the start of
 * a request ("one more thing").
 * @returns {{ value: number, used: number } | null}
 */
function numberWords(words) {
  const at = (i) => words[i]?.word;
  let i = 0;
  let value = 0;
  let large = false;
  if (UNITS.has(at(0)) && (at(1) === 'hundred' || TEENS.has(at(1)) || TENS.has(at(1)))) {
    value = UNITS.get(at(0)) * 100;
    large = true;
    i = at(1) === 'hundred' ? 2 : 1;
    if (i === 2 && at(i) === 'and' && isNumberWord(at(i + 1))) i += 1;
  }
  if (TEENS.has(at(i))) {
    value += TEENS.get(at(i));
    i += 1;
    large = true;
  } else if (TENS.has(at(i))) {
    value += TENS.get(at(i));
    i += 1;
    large = true;
    if (UNITS.has(at(i))) { value += UNITS.get(at(i)); i += 1; }
  } else if (UNITS.has(at(i))) {
    value += UNITS.get(at(i));
    i += 1;
  }
  return large ? { value, used: i } : null;
}

/** Split what follows her name into an optional ticket address and the rest. */
function readAddress(rest) {
  const digits = DIGIT_ADDRESS.exec(rest);
  if (digits) return { address: String(Number(digits[1])), rest: rest.slice(digits[0].length) };
  const words = leadingWords(rest);
  const number = numberWords(words);
  if (number) {
    const after = rest.slice(words[number.used - 1].end);
    if (!HYPHENATED.test(after)) return { address: String(number.value), rest: after };
  }
  return { address: null, rest };
}

/**
 * Match a wake phrase at the start of a transcript. Either a greeting comes
 * first ("Hi Yidhari ..."), or the transcript starts by calling her name on its
 * own: "Yidhari!", "Yidhari, run the tests", "Yidhari-57".
 * @param {unknown} transcript
 * @returns {{ address: string | null, request: string } | null} null when it is not a wake phrase.
 */
export function matchWake(transcript) {
  if (typeof transcript !== 'string') return null;
  const text = transcript.replace(/\s+/g, ' ').replace(LEADING_NOISE, '').replace(TRAILING_QUOTES, '').trim()
    .replace(INTERJECTION, '');
  const greeted = GREETED.exec(text);
  const wake = greeted ?? BARE.exec(text);
  if (!wake) return null;
  const { address, rest } = readAddress(text.slice(wake[0].length));
  // Without a greeting, "Yidhari is sleeping" mentions her; only a call wakes her.
  if (!greeted && !address && !CALL_END.test(rest)) return null;
  return { address, request: rest.replace(REQUEST_START, '').trim() };
}
