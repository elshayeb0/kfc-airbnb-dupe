import { CanActivate, createParamDecorator, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { AccountsService } from '../accounts/accounts.service';
import type { Actor } from '../accounts/actor';
import { ACCESS_COOKIE, readCookie } from '../accounts/cookies';

interface OptionalActorRequest extends Request { optionalActor: Actor | null }

/**
 * FLT-17: public reads that also give the assigned moderator a wider view.
 * No session cookie means a guest; a cookie that is present must authenticate, so a stale session is reported (401) and refreshed by the client.
 */
@Injectable()
export class OptionalActorGuard implements CanActivate {
  constructor(private readonly accounts: AccountsService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req: Request = context.switchToHttp().getRequest<Request>();
    const access: string = readCookie(req, ACCESS_COOKIE);
    const optionalActor: Actor | null = access === '' ? null : await this.accounts.authenticate(access);
    Object.assign(req, { optionalActor });
    return true;
  }
}

export const OptionalActorParam = createParamDecorator((_data: unknown, context: ExecutionContext): Actor | null => context.switchToHttp().getRequest<OptionalActorRequest>().optionalActor);

/** ACC-11: true only for the active assigned moderator of this airline (same rule as assertAirlineScope, as a boolean). */
export function isAssignedAirlineModerator(actor: Actor | null, airlineId: string): boolean {
  return actor !== null && actor.status === 'Active' && !actor.mustChangePassword && actor.role === 'AirlineModerator'
    && actor.moderatorAssignment?.kind === 'Airline' && actor.moderatorAssignment.providerId === airlineId;
}
