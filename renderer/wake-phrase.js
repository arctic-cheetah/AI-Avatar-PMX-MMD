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
const GREETING = String.raw`(?:hi|hiya|hey|hello|konnichiwa|ohay(?:ou|o|ō)(?:\s+gozaimasu)?)`;
/** Her whole name, with an optional honorific; a possessive ("Yidhari's") is not a call. */
const NAME = String.raw`yidhari(?:[\s-]?(?:chan|san|sama|senpai))?(?![\p{L}\p{N}'’])`;
const GREETED = new RegExp(String.raw`^${GREETING}[\s,.!]+${NAME}`, 'iu');
const BARE = new RegExp(String.raw`^${NAME}`, 'iu');
/** After her name alone, a call ends or carries on after punctuation: "Yidhari!", "Yidhari, run the tests". */
const CALL_END = /^(?:$|[,.!?…:;])/u;
const DIGIT_ADDRESS = /^(?:\s*#\s*|[\s-]+)(\d{1,6})(?![\p{L}\p{N}]|[.,]\d)/u;
const WORD = /[\s-]+([a-z]+)/iy;
const REQUEST_START = /^[\s,.!?:;…—–-]+/u;

const UNITS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEENS = {
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const isNumberWord = (word) => word in UNITS || word in TEENS || word in TENS;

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
 * "three hundred and fifty two"). A lone "one" to "nine" is left alone: it is
 * more likely the start of a request ("one more thing").
 * @returns {{ value: number, used: number } | null}
 */
function numberWords(words) {
  const at = (i) => words[i]?.word;
  let i = 0;
  let value = 0;
  let large = false;
  if (at(0) in UNITS && at(1) === 'hundred') {
    value = UNITS[at(0)] * 100;
    i = 2;
    large = true;
    if (at(i) === 'and' && isNumberWord(at(i + 1))) i += 1;
  }
  if (at(i) in TEENS) {
    value += TEENS[at(i)];
    i += 1;
    large = true;
  } else if (at(i) in TENS) {
    value += TENS[at(i)];
    i += 1;
    large = true;
    if (at(i) in UNITS) { value += UNITS[at(i)]; i += 1; }
  } else if (at(i) in UNITS) {
    value += UNITS[at(i)];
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
  if (number) return { address: String(number.value), rest: rest.slice(words[number.used - 1].end) };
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
  const text = transcript.replace(/\s+/g, ' ').trim();
  const greeted = GREETED.exec(text);
  const wake = greeted ?? BARE.exec(text);
  if (!wake) return null;
  const { address, rest } = readAddress(text.slice(wake[0].length));
  // Without a greeting, "Yidhari is sleeping" mentions her; only a call wakes her.
  if (!greeted && !address && !CALL_END.test(rest)) return null;
  return { address, request: rest.replace(REQUEST_START, '').trim() };
}
