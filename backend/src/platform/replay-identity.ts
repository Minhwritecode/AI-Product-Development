import { createHash } from 'node:crypto';

export function replayIdentity(namespace: string, subject: string, key: string): string {
  return createHash('sha256').update(JSON.stringify([namespace, subject, key])).digest('hex');
}

export function commandFingerprint(command: string, inputJson: string): string {
  return createHash('sha256').update(JSON.stringify([command, inputJson])).digest('hex');
}
