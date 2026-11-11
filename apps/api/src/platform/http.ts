import { ArgumentsHost, BadRequestException, Catch, ExceptionFilter, HttpException, Logger, RawBodyRequest, ValidationPipe } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { ValidationError } from 'class-validator';
import { StripeSignatureError, verifyStripeSignature } from './stripe-signature';

export interface CorrelatedRequest extends Request { requestId: string }
export interface ApiFieldError { field: string; code: string; message: string }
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
/** GEN-02: retain nested property/array paths without exposing validation target objects or submitted values. */
function validationFields(errors: readonly ValidationError[], prefix: string): ApiFieldError[] {
  return errors.flatMap((error: ValidationError): ApiFieldError[] => {
    const field: string = prefix ? `${prefix}.${error.property}` : error.property;
    const constraints: ApiFieldError[] = Object.entries(error.constraints ?? {}).map(([code, message]: [string, string]): ApiFieldError => ({ field, code, message }));
    return [...constraints, ...validationFields(error.children ?? [], field)];
  });
}
export function createRequestValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: false },
    validationError: { target: false, value: false },
    exceptionFactory: (errors: ValidationError[]): BadRequestException => {
      const fieldErrors: ApiFieldError[] = validationFields(errors, '');
      return new BadRequestException({ message: fieldErrors.map((error: ApiFieldError): string => error.message), fieldErrors });
    },
  });
}
/** PAY-01: only the exact webhook POST can use signed-provider authentication in place of browser Origin. */
function verifyWebhook(req: Request, res: Response, next: NextFunction, secret: string | null): void {
  const requestId: string = (req as CorrelatedRequest).requestId;
  if (!secret) {
    res.status(503).json({ code: 'STRIPE_WEBHOOK_UNAVAILABLE', message: 'Stripe webhook verification is not configured', requestId });
    return;
  }
  const signature: string | undefined = req.get('stripe-signature');
  const rawBody: Buffer | undefined = (req as RawBodyRequest<Request>).rawBody;
  if (!signature || !Buffer.isBuffer(rawBody) || !req.is('application/json')) {
    res.status(400).json({ code: 'STRIPE_SIGNATURE_INVALID', message: 'A signed raw JSON webhook body is required', requestId });
    return;
  }
  try {
    verifyStripeSignature(rawBody, signature, secret, Math.floor(Date.now() / 1000));
  } catch (error: unknown) {
    if (!(error instanceof StripeSignatureError)) { next(error); return; }
    res.status(400).json({ code: 'STRIPE_SIGNATURE_INVALID', message: error.message, requestId });
    return;
  }
  next();
}
/** Reject browser mutations without a trusted Origin; webhook exemption requires authenticated raw bytes. */
export function verifyOrigin(origins: readonly string[], stripeWebhookSecret: string | null): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === 'POST' && req.path === '/api/payments/webhook') { verifyWebhook(req, res, next, stripeWebhookSecret); return; }
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) { next(); return; }
    const supplied: string | undefined = req.get('origin');
    if (!supplied || !origins.includes(supplied)) {
      const requestId: string = (req as CorrelatedRequest).requestId;
      res.status(403).json({ code: 'ORIGIN_REJECTED', message: 'Request Origin is not allowed', requestId }); return;
    }
    next();
  };
}
function isFieldError(value: unknown): value is ApiFieldError {
  return typeof value === 'object' && value !== null && 'field' in value && typeof value.field === 'string'
    && 'code' in value && typeof value.code === 'string' && 'message' in value && typeof value.message === 'string';
}
function isEmailDuplicate(error: object): boolean {
  if (!('keyPattern' in error) || typeof error.keyPattern !== 'object' || error.keyPattern === null) return false;
  return 'emailNormalized' in error.keyPattern || 'email' in error.keyPattern;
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
    let fieldErrors: ApiFieldError[] | undefined;
    if (error instanceof HttpException) {
      status = error.getStatus(); code = `HTTP_${status}`;
      const body: string | object = error.getResponse();
      if (typeof body === 'string') message = body;
      else {
        if ('code' in body && typeof body.code === 'string') code = body.code;
        if ('message' in body && typeof body.message === 'string') message = body.message;
        else if ('message' in body && Array.isArray(body.message)) { message = 'Request validation failed'; details = body.message.filter((value: unknown): value is string => typeof value === 'string'); }
        if ('fieldErrors' in body && Array.isArray(body.fieldErrors)) fieldErrors = body.fieldErrors.filter(isFieldError).map((field: ApiFieldError): ApiFieldError => ({ field: field.field, code: field.code, message: field.message }));
      }
    } else if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
      status = 409; code = 'DUPLICATE_RECORD'; message = 'A record with that unique identity already exists';
      if (isEmailDuplicate(error)) fieldErrors = [{ field: 'email', code: 'unique', message: 'An account with this email already exists' }];
    }
    if (status === 500) Logger.error({ event: 'request_failed', requestId: request.requestId, errorType: error instanceof Error ? error.name : 'UnknownError' });
    response.status(status).json({ code, message, requestId: request.requestId, ...(details ? { details } : {}), ...(fieldErrors ? { fieldErrors } : {}) });
  }
}
