import type { ClientSession, Connection } from 'mongoose';

const sessionKey: unique symbol = Symbol('databaseTransactionSession');

/** Infrastructure-owned scope. Public domain interfaces never expose another domain's models. */
export interface TransactionScope {
  readonly connectionId: number;
  readonly [sessionKey]: ClientSession;
}

/** GEN-11/13: owning operations share one transaction; callbacks contain database work only. */
export function runDatabaseTransaction<Result>(connection: Connection, operation: (scope: TransactionScope) => Promise<Result>): Promise<Result> {
  return connection.transaction(
    (session: ClientSession): Promise<Result> => operation({ connectionId: connection.id, [sessionKey]: session }),
    { readPreference: 'primary', readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
  );
}

/** Reject expired scopes and accidental participation through a different connection. */
export function transactionSession(connection: Connection, scope: TransactionScope): ClientSession {
  const session: ClientSession = scope[sessionKey];
  if (scope.connectionId !== connection.id || !session || !session.inTransaction()) {
    throw new Error('Database operation requires an active transaction scope from the same connection');
  }
  return session;
}
