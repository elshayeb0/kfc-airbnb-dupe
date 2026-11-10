import type { Connection } from 'mongoose';
/** Refuse destructive test operations unless the real connected target is explicitly isolated. */
export function assertTestTarget(connection: Connection, applicationName: string, expectedTestName: string): void {
  if (connection.readyState !== 1 || !expectedTestName.startsWith('giu_airbnb_test_') || expectedTestName === applicationName || connection.name !== expectedTestName) {
    throw new Error('Test cleanup refused: connection must match the explicit isolated test database and differ from the application database');
  }
}
