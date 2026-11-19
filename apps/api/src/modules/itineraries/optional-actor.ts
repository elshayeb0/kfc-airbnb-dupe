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
 * ITN-21 (ACC-10): public itinerary reads are open to guests. Without an access cookie the request continues as a
 * guest. A supplied cookie is verified by Accounts' own authenticate operation and rejected exactly like the required
 * guard (invalid or expired 401, suspended 403, temporary password 403), never silently downgraded to a guest, so the
 * browser refreshes or signs in again. This mirrors the Accounts-owned OptionalAuthGuard proposed in #51 and is to be
 * replaced by it once that guard is merged.
 */
@Injectable()
export class OptionalActorGuard implements CanActivate {
  constructor(private readonly accounts: AccountsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request: OptionalActorRequest = context.switchToHttp().getRequest<OptionalActorRequest>();
    const access: string = readCookie(request, ACCESS_COOKIE);
    if (access === '') return true;
    const viewer: Actor = await this.accounts.authenticate(access);
    if (viewer.mustChangePassword) throw new ApiException(403, 'PASSWORD_CHANGE_REQUIRED', 'Change the temporary password before using this operation');
    request.viewer = viewer;
    return true;
  }
}

/** ITN-21: the signed-in viewer of a public route, or null for a guest (no access cookie). */
export const OptionalActorParam = createParamDecorator((_data: unknown, context: ExecutionContext): Actor | null => context.switchToHttp().getRequest<OptionalActorRequest>().viewer ?? null);
