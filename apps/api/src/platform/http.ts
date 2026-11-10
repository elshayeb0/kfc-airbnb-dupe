import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
export interface CorrelatedRequest extends Request { requestId: string }
export class ApiException extends HttpException {
  constructor(status: number, code: string, message: string) { super({ code, message }, status); }
}
export function correlate(req: Request, res: Response, next: NextFunction): void {
  const incoming: string | undefined = req.get('x-request-id');
  const requestId: string = incoming && /^[0-9a-f-]{36}$/i.test(incoming) ? incoming : randomUUID();
  Object.assign(req, { requestId });
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('Cache-Control', 'no-store');
  next();
}
/** Reject browser mutations without a trusted Origin; no permissive CORS/CSRF fallback. */
export function verifyOrigin(origins: readonly string[]): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) { next(); return; }
    const supplied: string | undefined = req.get('origin');
    if (!supplied || !origins.includes(supplied)) {
      const requestId: string = (req as CorrelatedRequest).requestId;
      res.status(403).json({ code: 'ORIGIN_REJECTED', message: 'Request Origin is not allowed', requestId }); return;
    }
    next();
  };
}
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response: Response = host.switchToHttp().getResponse<Response>();
    const request: CorrelatedRequest = host.switchToHttp().getRequest<CorrelatedRequest>();
    let status: number = 500;
    let code: string = 'INTERNAL_ERROR';
    let message: string = 'An unexpected server error occurred';
    let details: string[] | undefined;
    if (error instanceof HttpException) {
      status = error.getStatus(); code = `HTTP_${status}`;
      const body: string | object = error.getResponse();
      if (typeof body === 'string') message = body;
      else {
        if ('code' in body && typeof body.code === 'string') code = body.code;
        if ('message' in body && typeof body.message === 'string') message = body.message;
        else if ('message' in body && Array.isArray(body.message)) { message = 'Request validation failed'; details = body.message.filter((x: unknown): x is string => typeof x === 'string'); }
      }
    } else if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
      status = 409; code = 'DUPLICATE_RECORD'; message = 'A record with that unique identity already exists';
    }
    if (status === 500) Logger.error({ event: 'request_failed', requestId: request.requestId, errorType: error instanceof Error ? error.name : 'UnknownError' });
    response.status(status).json({ code, message, requestId: request.requestId, ...(details ? { details } : {}) });
  }
}
