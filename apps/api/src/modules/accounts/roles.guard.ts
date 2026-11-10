import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ActorRequest, Role } from './actor';
import { ApiException } from '../../platform/http';
const REQUIRED_ROLES = Symbol('REQUIRED_ROLES');
export const RequireRoles = (roles: readonly Role[]): MethodDecorator & ClassDecorator => SetMetadata(REQUIRED_ROLES, roles);
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  canActivate(context: ExecutionContext): boolean {
    const allowed: readonly Role[] | undefined = this.reflector.getAllAndOverride<readonly Role[]>(REQUIRED_ROLES, [context.getHandler(), context.getClass()]);
    const actor = context.switchToHttp().getRequest<ActorRequest>().actor;
    if (!actor || actor.mustChangePassword || !allowed?.includes(actor.role)) throw new ApiException(403, 'ROLE_FORBIDDEN', 'This operation requires an authorized role');
    return true;
  }
}
