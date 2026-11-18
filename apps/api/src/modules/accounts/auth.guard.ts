import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiException } from '../../platform/http';
import type { Request } from 'express';
import { AccountsService } from './accounts.service';
import { ACCESS_COOKIE, readCookie } from './cookies';
const TEMPORARY_ACCESS = Symbol('TEMPORARY_ACCESS');
export const AllowTemporaryPassword = (): MethodDecorator => SetMetadata(TEMPORARY_ACCESS, true);
/** ACC-10: verify the access credential and attach the live actor, applying the temporary-password restriction. */
async function attachActor(accounts: AccountsService, reflector: Reflector, context: ExecutionContext, req: Request, access: string): Promise<void> {
  const actor = await accounts.authenticate(access);
  if (actor.mustChangePassword && !reflector.get<boolean>(TEMPORARY_ACCESS, context.getHandler())) throw new ApiException(403, 'PASSWORD_CHANGE_REQUIRED', 'Change the temporary password before using this operation');
  Object.assign(req, { actor });
}
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly accounts: AccountsService, private readonly reflector: Reflector) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req: Request = context.switchToHttp().getRequest<Request>();
    await attachActor(this.accounts, this.reflector, context, req, readCookie(req, ACCESS_COOKIE));
    return true;
  }
}
/**
 * ACC-10, BLG-02: for routes open to guests. Without an access cookie the request continues as a guest;
 * a present but invalid or expired cookie is rejected exactly like AuthGuard, so the browser refreshes instead of downgrading.
 */
@Injectable()
export class OptionalAuthGuard implements CanActivate {
  constructor(private readonly accounts: AccountsService, private readonly reflector: Reflector) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req: Request = context.switchToHttp().getRequest<Request>();
    const access: string = readCookie(req, ACCESS_COOKIE);
    if (access !== '') await attachActor(this.accounts, this.reflector, context, req, access);
    return true;
  }
}
