import { z } from 'zod'

/**
 * Password rules (NIST SP 800-63B style): length over complexity, and refuse passwords that
 * appear at the top of breach lists. No forced symbols or rotation; those push people to weaker habits.
 */
const COMMON = new Set(
  `123456789 1234567890 12345678910 password password1 password12 password123 password1234 qwertyuiop qwerty123 qwerty1234
  1q2w3e4r5t 1q2w3e4r5t6y zaq12wsx iloveyou123 abc1234567 abcdefghij 0987654321 1111111111 0000000000 1234512345
  1234554321 9876543210 asdfghjkl1 asdfghjkl; qazwsxedc1 passw0rd123 letmein123 welcome123 welcome1234 admin12345
  administrator changeme123 football123 baseball123 dragon1234 sunshine123 princess123 trustno1234 monkey1234
  starwars123 superman123 iloveyou12 michael123 shadow1234 master1234 whatever12 freedom123 computer12 internet12
  qwertyuiop1 1qaz2wsx3edc agentdecode agentdecode1 agentdecode123`.split(/\s+/),
)

export const passwordSchema = z
  .string()
  .min(10, 'Use at least 10 characters. A few unrelated words work well.')
  .max(200, 'Use at most 200 characters')
  .refine((p) => !COMMON.has(p.toLowerCase()), 'This password is on lists of commonly used passwords. Choose another.')
  .refine((p) => new Set(p).size >= 4, 'This password repeats too few characters. Choose another.')
