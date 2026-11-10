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
