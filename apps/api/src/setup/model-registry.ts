import { ModelDefinition } from '@nestjs/mongoose';
import { ConfigurationError } from '../platform/config';
import { Connection, IndexDefinition, IndexOptions } from 'mongoose';
import { accountDefinitions } from '../modules/accounts/accounts.module';
import { referenceDefinitions } from '../modules/reference/reference.schemas';
import { flightDefinitions } from '../modules/flights/persistence/flights.schemas';
import { hotelDefinitions } from '../modules/hotels/persistence/hotels.schemas';
import { itineraryDefinitions } from '../modules/itineraries/persistence/itineraries.schemas';
import { communityDefinitions } from '../modules/community/persistence/community.schemas';
import { favouriteDefinitions } from '../modules/favourites/persistence/favourites.schemas';
import { sharedDefinitions } from '../modules/shared/persistence/shared.schemas';
import { paymentDefinitions } from '../modules/payments/persistence/payments.schemas';
import { buildCollectionValidator } from './collection-validator';
/** Setup tooling only: application domains must not use this registry to mutate foreign data. */
export const modelDefinitions: ModelDefinition[] = [...accountDefinitions, ...referenceDefinitions, ...flightDefinitions, ...hotelDefinitions, ...itineraryDefinitions, ...communityDefinitions, ...favouriteDefinitions, ...sharedDefinitions, ...paymentDefinitions];
/** Apply reviewed validators and additive indexes explicitly. Never synchronize/drop indexes. */
export async function setupCollections(connection: Connection): Promise<void> {
  const database = connection.db;
  if (!database) throw new Error('Database setup requires a connected MongoDB target');
  for (const definition of modelDefinitions) {
    const collection: string | undefined = definition.collection ?? definition.schema.options.collection;
    if (!collection) throw new Error(`Collection name missing for ${definition.name}`);
    // Compilation adds version-key metadata; validate the same schema runtime models use.
    const model = connection.models[definition.name] ?? connection.model(definition.name, definition.schema, collection);
    const validator = buildCollectionValidator(definition);
    if (await database.listCollections({ name: collection }).hasNext()) await database.command({ collMod: collection, validator, validationLevel: 'strict', validationAction: 'error' });
    else await database.createCollection(collection, { validator, validationLevel: 'strict', validationAction: 'error' });
    await model.createIndexes();
  }
}
function canonicalJson(value: unknown): string {
  const plain: unknown = JSON.parse(JSON.stringify(value));
  function order(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(order);
    if (item !== null && typeof item === 'object') return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, order(child)]));
    return item;
  }
  return JSON.stringify(order(plain));
}
/** Validate collection rules and unique indexes without changing database metadata at startup. */
export async function assertSetupReady(connection: Connection): Promise<void> {
  for (const definition of modelDefinitions) {
    const indexes: Array<[IndexDefinition, IndexOptions]> = definition.schema.indexes();
    const required = indexes.filter(([, options]) => options.unique === true);
    const collection: string | undefined = definition.collection ?? definition.schema.options.collection;
    if (!collection) throw new Error(`Collection name missing for ${definition.name}`);
    // Fresh setup CLIs need the same compiled version-key metadata as the application.
    if (!connection.models[definition.name]) connection.model(definition.name, definition.schema, collection);
    const metadata = await connection.db?.listCollections({ name: collection }).next();
    const options = metadata && 'options' in metadata ? metadata.options : undefined;
    if (!metadata || options?.validationAction !== 'error' || options?.validationLevel !== 'strict' || canonicalJson(options?.validator ?? {}) !== canonicalJson(buildCollectionValidator(definition))) {
      throw new ConfigurationError(`Database setup required for ${collection}; run npm run db:setup before starting the integrated application`);
    }
    const existing = await connection.collection(collection).indexes();
    for (const [keys, options] of required) {
      if (!existing.some(index => index.unique === true && JSON.stringify(index.key) === JSON.stringify(keys) && JSON.stringify(index.partialFilterExpression) === JSON.stringify(options.partialFilterExpression))) {
        throw new ConfigurationError(`Database setup required for ${collection}; run npm run db:setup before starting the integrated application`);
      }
    }
  }
}

/** FLT-27: additive setup is insufficient if superseded uniqueness still blocks adjustments.
 * Read-only startup gate; never drop or synchronize indexes from the application.
 */
export async function assertFlightModificationIndexesReady(connection: Connection): Promise<void> {
  if (!connection.db) throw new ConfigurationError('Flight modification requires a connected database');
  const legacy = [
    { collection: 'payments', keys: { bookingKind: 1, bookingId: 1 } },
    { collection: 'refunds', keys: { paymentId: 1 } },
  ];
  for (const item of legacy) {
    const indexes = await connection.collection(item.collection).indexes();
    if (indexes.some(index => index.unique === true && JSON.stringify(index.key) === JSON.stringify(item.keys))) {
      throw new ConfigurationError('FLT-27 financial index migration required for ' + item.collection + '; keep settlement disabled');
    }
  }
}
