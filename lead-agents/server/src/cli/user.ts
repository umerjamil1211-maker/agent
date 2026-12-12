/**
 * Manage dashboard accounts.
 *
 *   pnpm --filter @macwill/lead-server user:create <email> [name]   create, or reset the password of, an account
 *   pnpm --filter @macwill/lead-server user:list                     list accounts
 *   pnpm --filter @macwill/lead-server user:delete <email>           delete an account and sign it out everywhere
 *
 * The password is asked for on the terminal (not passed as an argument, so it stays out of the shell history).
 * Set USER_PASSWORD in the environment to run it without a prompt.
 */
import { createInterface } from 'node:readline/promises';
import { z } from 'zod';
import '../config.js';
import { MIN_PASSWORD_LENGTH, hashPassword } from '../lib/auth.js';
import { prisma } from '../lib/db.js';

async function askPassword(): Promise<string> {
  if (process.env.USER_PASSWORD) return process.env.USER_PASSWORD;
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  // Hide what is typed.
  const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
  let muted = false;
  out._writeToOutput = (s: string) => {
    if (!muted || s.includes('\n')) out.output.write(muted ? '\n' : s);
  };
  const ask = async (q: string) => {
    process.stdout.write(q);
    muted = true;
    const answer = await rl.question('');
    muted = false;
    return answer;
  };
  const first = await ask('Password: ');
  const second = await ask('Repeat password: ');
  rl.close();
  if (first !== second) throw new Error('The passwords do not match');
  return first;
}

async function main() {
  const [command, rawEmail, ...nameParts] = process.argv.slice(2);

  if (command === 'list') {
    const users = await prisma.user.findMany({ orderBy: { createdAt: 'asc' }, include: { _count: { select: { sessions: true } } } });
    if (!users.length) console.log('No accounts yet.');
    for (const u of users) console.log(`${u.email.padEnd(36)} ${String(u.name ?? '').padEnd(20)} last sign-in: ${u.lastLoginAt?.toISOString() ?? 'never'}  sessions: ${u._count.sessions}`);
    return;
  }

  const email = z.string().trim().toLowerCase().email().safeParse(rawEmail);
  if (!email.success) throw new Error('Give a valid email address');

  if (command === 'delete') {
    const { count } = await prisma.user.deleteMany({ where: { email: email.data } });
    console.log(count ? `Deleted ${email.data}` : `No account for ${email.data}`);
    return;
  }

  if (command === 'create') {
    const password = await askPassword();
    if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`Use at least ${MIN_PASSWORD_LENGTH} characters`);
    const name = nameParts.join(' ').trim() || null;
    const passwordHash = await hashPassword(password);
    const existing = await prisma.user.findUnique({ where: { email: email.data } });
    if (existing) {
      await prisma.user.update({ where: { id: existing.id }, data: { passwordHash, ...(name ? { name } : {}) } });
      await prisma.session.deleteMany({ where: { userId: existing.id } });
      console.log(`Password reset for ${email.data}; every browser signed in as this account is signed out.`);
    } else {
      await prisma.user.create({ data: { email: email.data, name, passwordHash } });
      console.log(`Created ${email.data}`);
    }
    return;
  }

  throw new Error('Usage: user.ts create <email> [name] | list | delete <email>');
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
