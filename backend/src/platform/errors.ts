import type { Actor, BranchAccess } from './types.js';

export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 400,
    public readonly fields: Record<string, string> = {}
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function assert(condition: unknown, code: string, message: string, statusCode = 400): asserts condition {
  if (!condition) throw new AppError(code, message, statusCode);
}

export function assertPermission(actor: Actor, permission: string, branchId?: string): void {
  const { permissions } = branchId ? branchAccess(actor, branchId) : actor;

  if (!permissions.includes('*') && !permissions.includes(permission)) {
    throw new AppError('FORBIDDEN', `Permission required: ${permission}`, 403);
  }
}

export function assertBranchScope(actor: { branchIds: string[] }, branchId: string): void {
  if (!actor.branchIds.includes('*') && !actor.branchIds.includes(branchId)) {
    throw new AppError('OUT_OF_SCOPE', 'Resource is outside the actor branch scope', 403);
  }
}

export function branchAccess(actor: Actor, branchId: string): BranchAccess {
  assertBranchScope(actor, branchId);

  if (!actor.branchAccess) return actor;

  return actor.branchAccess[branchId] ?? { roles: [], permissions: [] };
}
