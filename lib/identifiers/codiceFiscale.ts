// Italian codice fiscale (natural persons) structural validation.
//
// Format: 6 letters (surname/name), 2 year digits, month letter, 2 day digits, 4-character
// municipality code, check letter. Digits may be replaced by omocodia letters (L-V). The check
// letter is computed from the first 15 characters. Validation is structural only: it proves
// the value is well formed and internally consistent, never that it belongs to the person.
// No normalization other than removing whitespace is applied (exact-match rule).

const DIGIT_POSITIONS = [6, 7, 9, 10, 12, 13, 14];
const OMOCODIA = "LMNPQRSTUV";
const MONTHS = "ABCDEHLMPRST";
const ODD: Record<string, number> = {
  "0": 1, "1": 0, "2": 5, "3": 7, "4": 9, "5": 13, "6": 15, "7": 17, "8": 19, "9": 21,
  A: 1, B: 0, C: 5, D: 7, E: 9, F: 13, G: 15, H: 17, I: 19, J: 21, K: 2, L: 4, M: 18,
  N: 20, O: 11, P: 3, Q: 6, R: 8, S: 12, T: 14, U: 16, V: 10, W: 22, X: 25, Y: 24, Z: 23,
};

export function stripWhitespace(value: string): string {
  return value.replace(/\s+/g, "");
}

export function codiceFiscaleCheckLetter(first15: string): string {
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    const ch = first15[i];
    if (i % 2 === 0) sum += ODD[ch];
    else sum += /[0-9]/.test(ch) ? Number(ch) : ch.charCodeAt(0) - 65;
  }
  return String.fromCharCode(65 + (sum % 26));
}

export type CodiceFiscaleCheck = { valid: true } | { valid: false; reason: "LENGTH" | "CHARACTERS" | "MONTH" | "CHECK_LETTER" };

export function validateCodiceFiscale(raw: string): CodiceFiscaleCheck {
  const value = stripWhitespace(raw);
  if (value.length !== 16) return { valid: false, reason: "LENGTH" };
  for (let i = 0; i < 16; i++) {
    const ch = value[i];
    const ok = DIGIT_POSITIONS.includes(i) ? /[0-9]/.test(ch) || OMOCODIA.includes(ch) : /[A-Z]/.test(ch);
    if (!ok) return { valid: false, reason: "CHARACTERS" };
  }
  if (!MONTHS.includes(value[8])) return { valid: false, reason: "MONTH" };
  if (codiceFiscaleCheckLetter(value.slice(0, 15)) !== value[15]) return { valid: false, reason: "CHECK_LETTER" };
  return { valid: true };
}

/** Operator-facing mask: never more than the first three and the last character. */
export function maskIdentifier(raw: string): string {
  const value = stripWhitespace(raw);
  if (value.length <= 4) return "•".repeat(value.length);
  return value.slice(0, 3) + "•".repeat(value.length - 4) + value.slice(-1);
}
