import { ModelDefinition } from '@nestjs/mongoose';
import { Schema, SchemaType, Types } from 'mongoose';
import { flightCollectionRules } from '../modules/flights/persistence/flights.schemas';
import { hotelCollectionRules } from '../modules/hotels/persistence/hotels.schemas';
import { itineraryCollectionRules } from '../modules/itineraries/persistence/itineraries.schemas';
import { accountCollectionRules } from '../modules/accounts/persistence/user.schema';
import { communityCollectionRules } from '../modules/community/persistence/community.schemas';
import { paymentCollectionRules } from '../modules/payments/persistence/payments.schemas';
import { sharedCollectionRules } from '../modules/shared/persistence/shared.schemas';

/** MongoDB adapter shape, restricted to the JSON schema vocabulary emitted/enriched here. */
interface MongoJsonSchema {
  bsonType?: string | string[];
  properties?: Record<string, MongoJsonSchema>;
  items?: MongoJsonSchema;
  additionalProperties?: MongoJsonSchema | boolean;
  minimum?: number;
  maximum?: number | Types.Decimal128;
  multipleOf?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  exclusiveMinimum?: boolean;
  required?: string[];
  enum?: unknown[];
  oneOf?: MongoJsonSchema[];
}
interface DiscriminatorMapping {
  key: string;
  value: string | number;
  isRoot: boolean;
}
type DiscriminatorSchema = Schema & { discriminatorMapping?: DiscriminatorMapping };

interface PathOptions {
  min?: number;
  max?: number;
  minlength?: number;
  minLength?: number;
  maxlength?: number;
  maxLength?: number;
  match?: RegExp;
  required?: boolean | (() => boolean);
  exclusiveMinimum?: boolean;
  default?: unknown;
}

/** Mongoose emits types/required/enums, but not its numeric, length, regex or custom validators. */
function enrichPath(path: SchemaType, generated: MongoJsonSchema): MongoJsonSchema {
  const options: PathOptions = path.options as PathOptions;
  const integer: boolean = path.validators.some(validator => validator.validator === Number.isSafeInteger || validator.validator === Number.isInteger);
  const embedded: SchemaType | undefined = path.getEmbeddedSchemaType();
  const numberBounds: MongoJsonSchema = {
    ...(typeof options.min === 'number' ? { minimum: options.min } : {}),
    ...(typeof options.max === 'number' ? { maximum: options.max } : {}),
    ...(integer ? { multipleOf: 1 } : {}),
    ...(options.exclusiveMinimum === true ? { exclusiveMinimum: true } : {}),
  };
  const minimumLength: number | undefined = options.minlength ?? options.minLength;
  const maximumLength: number | undefined = options.maxlength ?? options.maxLength;
  const stringBounds: MongoJsonSchema = {
    ...(typeof minimumLength === 'number' ? { minLength: minimumLength } : path.instance === 'String' && options.required === true ? { minLength: 1 } : {}),
    ...(typeof maximumLength === 'number' ? { maxLength: maximumLength } : {}),
    ...(options.match instanceof RegExp ? { pattern: options.match.source } : {}),
  };
  const nested: MongoJsonSchema = path.schema ? enrichSchema(path.schema) : {};
  return {
    ...generated,
    ...numberBounds,
    ...(path.instance === 'Decimal128' ? { maximum: Types.Decimal128.fromString('9.999999999999999999999999999999999E+6144') } : {}),
    ...stringBounds,
    ...nested,
    ...(nested.oneOf && Array.isArray(generated.bsonType) && generated.bsonType.includes('null')
      ? { oneOf: [...nested.oneOf, { bsonType: 'null' }] } : {}),
    ...(embedded && path.instance === 'Array' && generated.items ? { items: enrichPath(embedded, generated.items) } : {}),
    ...(embedded && path.instance === 'Map' && typeof generated.additionalProperties === 'object' ? { additionalProperties: enrichPath(embedded, generated.additionalProperties) } : {}),
  };
}

function enrichSchema(schema: Schema): MongoJsonSchema {
  const generated: MongoJsonSchema = schema.toJSONSchema({ useBsonType: true }) as MongoJsonSchema;
  const properties: Record<string, MongoJsonSchema> = Object.fromEntries(
    Object.entries(generated.properties ?? {}).map(([name, property]: [string, MongoJsonSchema]): [string, MongoJsonSchema] => {
      const path: SchemaType = schema.path(name);
      return [name, enrichPath(path, property)];
    }),
  );
  const variants: MongoJsonSchema[] = Object.values(schema.discriminators ?? {}).map(discriminatorVariant);
  const explicitNulls: string[] = Object.entries(schema.paths)
    .filter(([, path]: [string, SchemaType]): boolean => (path.options as PathOptions).default === null)
    .map(([name]: [string, SchemaType]): string => name);
  return {
    ...generated,
    properties,
    required: [...new Set([...(generated.required ?? []), ...explicitNulls])],
    ...(variants.length > 0 ? { oneOf: variants } : { additionalProperties: false }),
  };
}

/** Select the exact registered discriminator and retain all generated required payload fields/bounds. */
function discriminatorVariant(schema: Schema): MongoJsonSchema {
  const mapping: DiscriminatorMapping | undefined = (schema as DiscriminatorSchema).discriminatorMapping;
  if (!mapping || mapping.isRoot) throw new TypeError('Embedded discriminator schema requires a concrete discriminatorMapping key and value.');
  const variant: MongoJsonSchema = enrichSchema(schema);
  const discriminatorProperty: MongoJsonSchema | undefined = variant.properties?.[mapping.key];
  return {
    ...variant,
    bsonType: 'object',
    required: [...new Set([...(variant.required ?? []), mapping.key])],
    properties: { ...variant.properties, [mapping.key]: { ...discriminatorProperty, enum: [mapping.value] } },
  };
}

/** Explicit setup only. Server validation backs local invariants; owning operations still enforce cross-record rules. */
export function buildCollectionValidator(definition: ModelDefinition): Record<string, unknown> {
  const supplements: Readonly<Record<string, Record<string, unknown>>> = {
    ...accountCollectionRules, ...flightCollectionRules, ...hotelCollectionRules,
    ...itineraryCollectionRules, ...communityCollectionRules, ...paymentCollectionRules, ...sharedCollectionRules,
  };
  const supplement: Record<string, unknown> | undefined = supplements[definition.name];
  const generated: MongoJsonSchema = enrichSchema(definition.schema);
  return supplement ? { $and: [{ $jsonSchema: generated }, supplement] } : { $jsonSchema: generated };
}
