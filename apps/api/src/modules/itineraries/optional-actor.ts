import { CanActivate, createParamDecorator, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';
import { ACCESS_COOKIE, readCookie } from '../accounts/cookies';

interface OptionalActorRequest extends Request {
  viewer?: Actor;
}

/**
 * ITN-21: public itinerary reads are open to guests. When a valid session cookie is present, Accounts' own
 * authenticate operation identifies the viewer (used only to choose the budget currency); a missing, expired,
 * invalid or suspended session simply means a guest, never an error, because the route itself is public.
 */
@Injectable()
export class OptionalActorGuard implements CanActivate {
  constructor(private readonly accounts: AccountsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request: OptionalActorRequest = context.switchToHttp().getRequest<OptionalActorRequest>();
    const access: string = readCookie(request, ACCESS_COOKIE);
    if (access === '') return true;
    try {
      request.viewer = await this.accounts.authenticate(access);
    } catch (error: unknown) {
      // 401 (no valid session) and 403 (for example a suspended account) both leave the viewer a guest here.
      if (!(error instanceof ApiException) || (error.getStatus() !== 401 && error.getStatus() !== 403)) throw error;
    }
    return true;
  }
}

/** ITN-21: the signed-in viewer of a public route, or null for a guest. */
export const OptionalActorParam = createParamDecorator((_data: unknown, context: ExecutionContext): Actor | null => context.switchToHttp().getRequest<OptionalActorRequest>().viewer ?? null);
