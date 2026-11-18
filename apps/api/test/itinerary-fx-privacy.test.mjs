import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { ModulesContainer } from '@nestjs/core';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { FlightsModule } from '../dist/modules/flights/flights.module.js';
import { HotelsModule } from '../dist/modules/hotels/hotels.module.js';
import { PaymentsModule } from '../dist/modules/payments/payments.module.js';
import { ItinerariesModule } from '../dist/modules/itineraries/itineraries.module.js';
import { FxRatesService } from '../dist/modules/itineraries/fx-rates.service.js';
import { BudgetSummaryService } from '../dist/modules/itineraries/budget-summary.service.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app;
before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.init();
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('ITN-18/PAY-04: the full application wires FX only inside Itineraries; booking domains cannot reach conversion', () => {
  const modules = [...app.get(ModulesContainer).values()];
  const named = metatype => modules.filter(module => module.metatype === metatype);
  const [itineraries] = named(ItinerariesModule);
  assert.ok(itineraries, 'the application registers the Itineraries module');
  for (const service of [FxRatesService, BudgetSummaryService]) {
    assert.ok(itineraries.providers.has(service), `${service.name} is provided by Itineraries`);
    assert.equal(itineraries.exports.has(service), false, `${service.name} is not exported, so no importer can inject it`);
    const owners = modules.filter(module => module.providers.has(service)).map(module => module.metatype.name);
    assert.deepEqual(owners, ['ItinerariesModule'], `${service.name} exists in no other module`);
  }
  for (const domain of [PaymentsModule, FlightsModule, HotelsModule]) {
    for (const module of named(domain)) {
      const reachable = [...module.imports].some(imported => imported.exports.has(FxRatesService) || imported.exports.has(BudgetSummaryService));
      assert.equal(reachable, false, `${domain.name} imports nothing that exports conversion`);
    }
    assert.ok(named(domain).length > 0, `${domain.name} is part of the application`);
  }
});

test('ITN-18/PAY-04: no other domain imports the FX, conversion or summary code', async () => {
  const modules = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/modules');
  const offenders = [];
  for (const domain of await readdir(modules)) {
    if (domain === 'itineraries') continue;
    for (const entry of await readdir(path.join(modules, domain), { recursive: true })) {
      if (!entry.endsWith('.ts')) continue;
      const source = await readFile(path.join(modules, domain, entry), 'utf8');
      if (/from\s+['"][^'"]*itineraries\/(?:fx[^'"]*|budget-math|budget-summary[^'"]*)['"]/.test(source)) offenders.push(`${domain}/${entry}`);
    }
  }
  assert.deepEqual(offenders, []);
});
