import bcrypt from 'bcryptjs';

const ROUNDS = Number(process.env.BCRYPT_ROUNDS ?? 12);
// Compared against when no user matches, so an unknown login takes as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', ROUNDS);

export const hashPassword = (password: string) => bcrypt.hash(password, ROUNDS);

export const verifyPassword = (password: string, hash?: string | null) =>
  bcrypt.compare(password, hash ?? DUMMY_HASH).then((ok) => ok && !!hash);

/** Normalises a Saudi phone number to 9665XXXXXXXX so different spellings sign in. */
export function normalizePhone(input: string): string {
  const digits = input.replace(/\D/g, '');
  if (digits.startsWith('00966')) return digits.slice(2);
  if (digits.startsWith('966')) return digits;
  if (digits.startsWith('05')) return '966' + digits.slice(1);
  if (digits.startsWith('5') && digits.length === 9) return '966' + digits;
  return digits;
}

/** Passwords anyone would try first; refused whatever their length. */
const COMMON = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890', '0123456789', 'qwerty123',
  'qwertyuiop', '11111111', '00000000', 'iloveyou', 'admin123', 'welcome1', 'masheed123', 'masheed2026',
  'abc12345', 'a12345678', 'p@ssw0rd', 'passw0rd', 'letmein1', 'aa123456', '1q2w3e4r', '1qaz2wsx', 'zaq12wsx',
]);

/**
 * At least 10 characters, not a common password, not built on the user's own email or phone,
 * and not one character repeated. Returns why it's refused, or null when it's fine.
 */
export function passwordProblem(password: string, user: { email?: string | null; phone?: string | null } = {}): string | null {
  const p = password.trim();
  if (p.length < 10) return 'The password must be at least 10 characters';
  const lower = p.toLowerCase();
  if (COMMON.has(lower) || COMMON.has(lower.replace(/\d+$/, ''))) return 'This password is too common';
  if (/^(.)\1+$/.test(p) || /^\d+$/.test(p) || /^(0123456789|1234567890|abcdefghij)/.test(lower)) return 'This password is too easy to guess';
  const local = user.email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && lower.includes(local)) return 'The password must not contain your email';
  const digits = user.phone?.replace(/\D/g, '').slice(-8);
  if (digits && p.replace(/\D/g, '').includes(digits)) return 'The password must not contain your phone number';
  return null;
}
