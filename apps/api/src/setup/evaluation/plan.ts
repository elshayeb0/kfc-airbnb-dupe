import { PLATFORM_CURRENCY } from '../../platform/money';
import { EVALUATION_TIME_ZONE, evaluationDate } from './dates';
import { evaluationManifestHash, type EvaluationManifest, type EvaluationSeedRow } from './manifest';
import { assertEvaluationDatabaseName, EVALUATION_SCHEMA, type EvaluationIdentity } from './target';

export interface ReferenceIdentity {
  readonly cities: readonly { readonly city_id: string; readonly name: string; readonly country_code: string }[];
  readonly airports: readonly { readonly iata_code: string; readonly city_id: string; readonly time_zone: string }[];
}
export interface EvaluationPreparationStage {
  readonly id: string;
  readonly dependsOn: readonly string[];
  readonly seedIds: readonly string[];
}

export interface EvaluationPlan {
  readonly identity: EvaluationIdentity;
  readonly date: string;
  readonly timeZone: typeof EVALUATION_TIME_ZONE;
  readonly dates: readonly { readonly offset: number; readonly date: string }[];
  readonly blockers: readonly string[];
  readonly rows: readonly EvaluationSeedRow[];
  readonly preparation: readonly EvaluationPreparationStage[];
  readonly auxiliaryRequirements: readonly string[];
  readonly protectedIds: readonly string[];
  readonly justInTime: readonly string[];
  readonly financialReset: 'NewGenerationPreservingProviderHistory';
  readonly historicalFixtures: 'ProposalOnlyWithSyntheticProvenance';
  readonly externalOperations: 'None';
}

/** GEN-12/PAY-04: compile a complete offline plan, retaining absent official Luxor/LXR as blockers. */
export function planEvaluation(manifest: EvaluationManifest, references: ReferenceIdentity, date: string, databaseName: string, generation: number): EvaluationPlan {
  assertEvaluationDatabaseName(databaseName);
  const normalizedDate: string = evaluationDate(date, 0);
  if (!Number.isSafeInteger(generation) || generation < 1) throw new RangeError('Evaluation generation must be a positive safe integer');
  const cairo: boolean = references.cities.some((city): boolean => city.city_id === 'cairo' && city.country_code === 'EG');
  const luxor: readonly { readonly city_id: string; readonly name: string; readonly country_code: string }[] = references.cities.filter((city): boolean => city.name.toLowerCase() === 'luxor' && city.country_code === 'EG');
  const airport: boolean = references.airports.some((item): boolean => item.iata_code === 'LXR' && luxor.some((city): boolean => city.city_id === item.city_id) && item.time_zone.length > 0);
  const blockers: string[] = [
    ...(!cairo ? ['REF: official Cairo city is missing'] : []),
    ...(luxor.length !== 1 || !airport ? ['REF/F1/F2/H4/I1: obtain official Luxor city and LXR airport IDs/timezone; invented references and substitutions are forbidden'] : []),
    'Live evaluation seed/reset, historical fixture preparation, genuine Stripe payments and natural lifecycle acceptance are not implemented by this offline plan',
  ];
  return {
    identity: { databaseName, date: normalizedDate, timeZone: EVALUATION_TIME_ZONE, schema: EVALUATION_SCHEMA, currency: PLATFORM_CURRENCY, generation, manifestHash: evaluationManifestHash(manifest) },
    date: normalizedDate, timeZone: EVALUATION_TIME_ZONE,
    dates: [1, 5, 6, 7, 8, 9, 20, 22, 30].map((offset: number): { readonly offset: number; readonly date: string } => ({ offset, date: evaluationDate(normalizedDate, offset) })),
    blockers, rows: manifest.rows.map((row: EvaluationSeedRow): EvaluationSeedRow => ({ ...row })),
    preparation: [
      { id: 'ReferenceAndCurrency', dependsOn: [], seedIds: ['REF', 'CFG'] },
      { id: 'BaseAccounts', dependsOn: ['ReferenceAndCurrency'], seedIds: ['A1', 'U1', 'U2', 'U3', 'U4', 'U5', 'U6', 'U7'] },
      { id: 'CreateProviders', dependsOn: ['BaseAccounts'], seedIds: ['AL1', 'AL2', 'AL4', 'H1', 'H2', 'H4'] },
      { id: 'AssignModerators', dependsOn: ['CreateProviders'], seedIds: ['M1', 'M2', 'M3', 'M4', 'M5', 'ACC-LIST'] },
      { id: 'ConfigureProvidersAndCatalog', dependsOn: ['AssignModerators'], seedIds: ['AL1', 'AL2', 'AL4', 'H1', 'H2', 'H4', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10 / F11', 'EMPTY', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8'] },
      { id: 'GenuinePaymentAndHistoricalPreparation', dependsOn: ['ConfigureProvidersAndCatalog'], seedIds: ['STR', 'FB1', 'FB2', 'FB3', 'FB4', 'FB5', 'FB6', 'FB7', 'HB1', 'HB2', 'HB3', 'HB4', 'HB5', 'HB6', 'RV1', 'NOT1'] },
      { id: 'ItinerariesAndFx', dependsOn: ['BaseAccounts', 'GenuinePaymentAndHistoricalPreparation'], seedIds: ['I1', 'I2', 'I3 / I3c', 'I4', 'I5', 'I6 / I7', 'FX1', 'FXF'] },
      { id: 'PostsMediaAndInteractions', dependsOn: ['BaseAccounts', 'ItinerariesAndFx'], seedIds: ['P1', 'P2', 'P3', 'P4-P14', 'C1 / L1', 'IMG'] },
      { id: 'ReportsAndAudit', dependsOn: ['PostsMediaAndInteractions', 'GenuinePaymentAndHistoricalPreparation'], seedIds: ['REP1-REP4', 'MOD1', 'LOG1'] },
      { id: 'RenderingAndSelectedBonuses', dependsOn: ['ReportsAndAudit'], seedIds: ['REN1-REN3', 'BUILD', 'BON-*'] },
      { id: 'LiveOnlyReapplication', dependsOn: ['RenderingAndSelectedBonuses'], seedIds: ['U4', 'S1', 'HOLD-F5', 'NEW-MOD', 'AL3 / H3'] },
    ],
    auxiliaryRequirements: ['P15 owned by U5', 'C2 on P2 and unreported C3', 'Published post owned by U6', 'At least 11 distinct traveler authors and 11 Completed review-supporting stays; HB1 remains unreviewed', 'Auxiliary nonprotected notification/cancellation source bookings', 'Historical fixture provenance remains explicit and requires a separate approved preparation adapter'],
    protectedIds: ['FB1', 'HB2', 'F4', 'R1'], justInTime: ['U4', 'S1', 'HOLD-F5'],
    financialReset: 'NewGenerationPreservingProviderHistory', historicalFixtures: 'ProposalOnlyWithSyntheticProvenance', externalOperations: 'None',
  };
}
