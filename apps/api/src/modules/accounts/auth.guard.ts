import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiException } from '../../platform/http';
import type { Request } from 'express';
import { AccountsService } from './accounts.service';
import { ACCESS_COOKIE, readCookie } from './cookies';
const TEMPORARY_ACCESS = Symbol('TEMPORARY_ACCESS');
export const AllowTemporaryPassword = (): MethodDecorator => SetMetadata(TEMPORARY_ACCESS, true);
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly accounts: AccountsService, private readonly reflector: Reflector) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req: Request = context.switchToHttp().getRequest<Request>();
    const actor = await this.accounts.authenticate(readCookie(req, ACCESS_COOKIE));
    if (actor.mustChangePassword && !this.reflector.get<boolean>(TEMPORARY_ACCESS, context.getHandler())) throw new ApiException(403, 'PASSWORD_CHANGE_REQUIRED', 'Change the temporary password before using this operation');
    Object.assign(req, { actor }); return true;
  }
}
/** True only when the request carries the cookie at all, even with an empty value. */
function hasCookie(req: Request, name: string): boolean {
  const cookies: unknown = req.cookies;
  return typeof cookies === 'object' && cookies !== null && name in cookies;
}
/**
 * Public routes that show more to a signed-in actor (for example HTL-02 details of an assigned moderator's own
 * inactive hotel). Only an absent access cookie means a guest (`actor: null`). A cookie that is present, even
 * empty, is authenticated exactly like AuthGuard: an empty, invalid, expired or revoked credential is rejected,
 * never silently downgraded to a guest, and a temporary-password session must change its password first unless
 * the handler allows it (ACC-07a), just as AuthGuard does.
 */
@Injectable()
export class OptionalAuthGuard implements CanActivate {
  constructor(private readonly accounts: AccountsService, private readonly reflector: Reflector) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req: Request = context.switchToHttp().getRequest<Request>();
    if (!hasCookie(req, ACCESS_COOKIE)) { Object.assign(req, { actor: null }); return true; }
    const actor = await this.accounts.authenticate(readCookie(req, ACCESS_COOKIE));
    if (actor.mustChangePassword && !this.reflector.get<boolean>(TEMPORARY_ACCESS, context.getHandler())) throw new ApiException(403, 'PASSWORD_CHANGE_REQUIRED', 'Change the temporary password before using this operation');
    Object.assign(req, { actor }); return true;
  }
}
