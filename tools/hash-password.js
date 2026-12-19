#!/usr/bin/env node
// Prints an scrypt hash of a password, for ADMIN_PASSWORD_HASH, so the password itself needn't be in the environment.
import { createInterface } from 'node:readline';
import { hashPassword } from '../src/web/auth.js';

const rl = createInterface({ input: process.stdin, output: process.stderr });
rl.question('Password (at least 12 characters): ', (pw) => {
  rl.close();
  if (pw.length < 12) {
    console.error('Too short.');
    process.exit(1);
  }
  console.log(hashPassword(pw));
});
