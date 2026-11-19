import { ApiException } from '../../platform/http';
import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
export const roles = ['RegisteredUser', 'Administrator', 'AirlineModerator', 'HotelModerator'] as const;
export type Role = typeof roles[number];
export type AccountStatus = 'Active' | 'Suspended' | 'Deactivated';
export interface ProviderAssignment { kind: 'Airline' | 'Hotel'; providerId: string }
export interface Actor {
  id: string; name: string; role: Role; status: AccountStatus; preferredCurrency: string;
  moderatorAssignment: ProviderAssignment | null; mustChangePassword: boolean;
}
export interface ActorRequest extends Request { actor: Actor }
export const ActorParam = createParamDecorator((_data: unknown, context: ExecutionContext): Actor => context.switchToHttp().getRequest<ActorRequest>().actor);
/** The actor set by OptionalAuthGuard: null for a guest (no access cookie). */
export interface OptionalActorRequest extends Request { actor: Actor | null }
export const OptionalActorParam = createParamDecorator((_data: unknown, context: ExecutionContext): Actor | null => context.switchToHttp().getRequest<OptionalActorRequest>().actor ?? null);

/** ACC-11/FLT-29: an airline operation checks the current actor's own assignment. */
export function assertAirlineScope(actor: Actor, airlineId: string): void {
  if (actor.status !== 'Active' || actor.mustChangePassword || actor.role !== 'AirlineModerator' || actor.moderatorAssignment?.kind !== 'Airline' || actor.moderatorAssignment.providerId !== airlineId) throw new ApiException(403, 'PROVIDER_FORBIDDEN', 'This operation requires the assigned airline moderator');
}
/** ACC-11/HTL-22: hotel operations cannot accept another provider's moderator. */
export function assertHotelScope(actor: Actor, hotelId: string): void {
  if (actor.status !== 'Active' || actor.mustChangePassword || actor.role !== 'HotelModerator' || actor.moderatorAssignment?.kind !== 'Hotel' || actor.moderatorAssignment.providerId !== hotelId) throw new ApiException(403, 'PROVIDER_FORBIDDEN', 'This operation requires the assigned hotel moderator');
}
