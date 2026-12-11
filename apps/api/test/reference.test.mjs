import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { ReferenceModule } from '../dist/modules/reference/reference.module.js';
import { ReferenceService } from '../dist/modules/reference/reference.service.js';
import { referenceDefinitions } from '../dist/modules/reference/reference.schemas.js';
import { seedReferenceData } from '../dist/setup/reference-seed.js';
import { startTestDatabase } from './helpers.mjs';

const sourcePath = fileURLToPath(new URL('../../../docs/requirements/reference-data.json', import.meta.url));

test('reference seed preserves source records, reruns safely and exposes stable pages', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, {
    dbName: database.databaseName, autoIndex: false, autoCreate: false,
  }).asPromise();
  try {
    for (const definition of referenceDefinitions) {
      const model = connection.model(definition.name, definition.schema, definition.collection);
      await model.createCollection();
      await model.createIndexes();
    }
    await seedReferenceData(connection, sourcePath);
    await seedReferenceData(connection, sourcePath);
    const source = JSON.parse(await readFile(sourcePath, 'utf8'));
    const names = ['Country', 'City', 'Airport', 'Attraction', 'SupportedCurrency'];
    const service = new ReferenceService(...names.map((name) => connection.model(name)), connection);
    for (const [kind, rows, key] of [
      ['countries', source.countries, 'code'], ['cities', source.cities, 'city_id'],
      ['airports', source.airports, 'iata_code'], ['attractions', source.attractions, 'attraction_id'],
    ]) {
      const result = await service.list(kind, 1);
      assert.equal(result.total, 8);
      assert.equal(result.pageSize, 10);
      assert.deepEqual(result.items.map((item) => item.id), rows.map((row) => row[key]).sort());
      for (const row of rows) {
        const item = result.items.find((value) => value.id === row[key]);
        assert.equal(item.name, row.name);
        if (row.country_code) assert.equal(item.countryCode, row.country_code);
        if (row.city_id && kind !== 'cities') assert.equal(item.cityId, row.city_id);
        if (row.time_zone) assert.equal(item.timeZone, row.time_zone);
        if (row.currency) assert.equal(item.currencyCode, row.currency);
        assert.equal('_id' in item, false);
        assert.equal('__v' in item, false);
      }
    }
    assert.deepEqual(await service.airportFacts('CAI', null), { airportCode: 'CAI', name: source.airports.find(row => row.iata_code === 'CAI').name, cityId: 'cairo', countryCode: 'EG', timeZone: 'Africa/Cairo' });
    assert.deepEqual(await service.hotelCityFacts('cairo', null), { cityId: 'cairo', name: 'Cairo', countryCode: 'EG', timeZone: 'Africa/Cairo' });
    assert.equal((await service.countryFacts('EG', null)).currencyCode, 'EGP');
    assert.equal((await service.supportedCurrencyFacts('JPY', null)).fractionDigits, 0);
    for (const [method, identity] of [['airportFacts', 'ZZZ'], ['cityFacts', 'unknown'], ['countryFacts', 'XX'], ['supportedCurrencyFacts', 'XXX']]) await assert.rejects(service[method](identity, null), /Unknown/);
    const currencies = await service.list('currencies', 1);
    assert.equal(currencies.total, 7);
    assert.deepEqual(currencies.items.map((item) => item.id), ['AED', 'EGP', 'EUR', 'GBP', 'JPY', 'SAR', 'USD']);
    await connection.model('City').insertMany(Array.from({ length: 7 }, (_, index) => ({ _id: `extra-${index}`, name: `Extra ${index}`, countryCode: 'EG' })));
    await assert.rejects(service.hotelCityFacts('extra-0', null), /no airport time zone/);
    await connection.model('Airport').create({ _id: 'TST', name: 'Conflicting reference', cityId: 'cairo', countryCode: 'EG', timeZone: 'Etc/UTC' });
    await assert.rejects(service.hotelCityFacts('cairo', null), /conflicting airport time zones/);
    await connection.model('Airport').deleteOne({ _id: 'TST' });
    const { runDatabaseTransaction } = await import('../dist/database/transaction.js');
    await runDatabaseTransaction(connection, async scope => {
      assert.equal((await service.cityFacts('cairo', scope)).countryCode, 'EG');
      assert.equal((await service.hotelCityFacts('cairo', scope)).timeZone, 'Africa/Cairo');
    });
    const first = await service.list('cities', 1);
    const second = await service.list('cities', 2);
    assert.equal(first.items.length, 10);
    assert.equal(second.items.length, 5);
    assert.equal(second.total, 15);
    assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, 15);
    assert.deepEqual(await service.list('airports', 2), { items: [], page: 2, pageSize: 10, total: 8 });
    for (const page of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER]) {
      await assert.rejects(service.list('cities', page), /page/i);
    }
    await assert.rejects(service.list('unknown', 1), /kind/i);
  } finally {
    await connection.close();
    await database.server.stop();
  }
});

test('GEN-12 every seeded reference record links to existing records and every city can host a hotel', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, {
    dbName: database.databaseName, autoIndex: false, autoCreate: false,
  }).asPromise();
  try {
    for (const definition of referenceDefinitions) {
      const model = connection.model(definition.name, definition.schema, definition.collection);
      await model.createCollection();
      await model.createIndexes();
    }
    await seedReferenceData(connection, sourcePath);
    const reference = new ReferenceService(...['Country', 'City', 'Airport', 'Attraction', 'SupportedCurrency'].map((name) => connection.model(name)), connection);
    const seeded = async (kind) => {
      const items = [];
      for (let page = 1; ; page += 1) {
        const result = await reference.list(kind, page);
        items.push(...result.items);
        if (result.items.length === 0 || items.length >= result.total) {
          assert.equal(items.length, result.total, `every seeded ${kind} record is collected across pages`);
          assert.equal(new Set(items.map((item) => item.id)).size, items.length, `no seeded ${kind} record repeats across pages`);
          return items;
        }
      }
    };
    const cities = await seeded('cities');

    for (const row of cities) {
      const city = await reference.cityFacts(row.id, null);
      await reference.countryFacts(city.countryCode, null);
      const hotelCity = await reference.hotelCityFacts(row.id, null);
      assert.equal(hotelCity.countryCode, city.countryCode);
      assert.ok(hotelCity.timeZone.length > 0, `${row.id} resolves exactly one airport time zone`);
    }
    for (const row of await seeded('airports')) {
      const airport = await reference.airportFacts(row.id, null);
      const city = await reference.cityFacts(airport.cityId, null);
      assert.equal(airport.countryCode, city.countryCode, `${airport.airportCode} lies in its city's country`);
      assert.equal((await reference.hotelCityFacts(airport.cityId, null)).timeZone, airport.timeZone);
    }
    for (const row of await seeded('attractions')) {
      const attraction = await reference.attractionFacts(row.id, null);
      await reference.cityFacts(attraction.cityId, null);
    }
    const countryCurrencies = new Set();
    for (const row of await seeded('countries')) {
      const country = await reference.countryFacts(row.id, null);
      assert.equal((await reference.supportedCurrencyFacts(country.currencyCode, null)).currencyCode, country.currencyCode);
      assert.ok(cities.some((city) => city.countryCode === country.countryCode), `${country.countryCode} has at least one city`);
      countryCurrencies.add(country.currencyCode);
    }
    assert.deepEqual((await seeded('currencies')).map((item) => item.id).sort(), [...countryCurrencies].sort(), 'every supported currency belongs to a country');
  } finally {
    await connection.close();
    await database.server.stop();
  }
});

test('invalid reference snapshots reject before any upsert', async () => {
  const database = await startTestDatabase();
  const connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }).asPromise();
  const directory = await mkdtemp(join(tmpdir(), 'giu-reference-'));
  const snapshotPath = join(directory, 'invalid.json');
  try {
    const source = JSON.parse(await readFile(sourcePath, 'utf8'));
    const invalid = [
      { ...source, cities: source.cities.map((row, index) => index === 0 ? { ...row, country_code: 'XX' } : row) },
      { ...source, airports: source.airports.map((row, index) => index === 0 ? { ...row, time_zone: 'Invalid/Zone' } : row) },
      { ...source, airports: source.airports.map((row, index) => index === 0 ? { ...row, country_code: 'US' } : row) },
      { ...source, airports: source.airports.map((row, index) => index === 0 ? { ...row, time_zone: '+01:00' } : row) },
      { ...source, airports: source.airports.map((row, index) => index === 0 ? { ...row, city_id: 'atlantis' } : row) },
      { ...source, attractions: source.attractions.map((row, index) => index === 0 ? { ...row, city_id: 'atlantis' } : row) },
      { ...source, attractions: [...source.attractions, source.attractions[0]] },
      { ...source, countries: [{ code: 'EG' }] },
      { ...source, cities: source.cities.map((row, index) => index === 0 ? { ...row, surprise: true } : row) },
    ];
    for (const snapshot of invalid) {
      await writeFile(snapshotPath, JSON.stringify(snapshot));
      await assert.rejects(seedReferenceData(connection, snapshotPath));
      assert.deepEqual(await connection.db.listCollections().toArray(), []);
    }
  } finally {
    await connection.close();
    await database.server.stop();
    await rm(directory, { recursive: true });
  }
});


test('public reference HTTP reads validate kind/page, reject extra query fields and document DTOs', async () => {
  const database = await startTestDatabase();
  class ReferenceTestModule {}
  Module({ imports: [MongooseModule.forRoot(database.uri, { dbName: database.databaseName, autoCreate: false, autoIndex: false }), ReferenceModule] })(ReferenceTestModule);
  const app = await NestFactory.create(ReferenceTestModule, { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  try {
    const connection = app.get('DatabaseConnection');
    await seedReferenceData(connection, sourcePath);
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const response = await fetch(`${base}/api/reference/countries`);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.total, 8);
    assert.equal(result.page, 1);
    assert.equal(result.pageSize, 10);
    for (const path of ['unknown', 'cities?page=0', 'cities?page=-1', 'cities?page=1.2', 'cities?page=NaN', 'cities?page=214748365', 'cities?page=1&page=2', 'cities?unexpected=yes']) {
      const invalidResponse = await fetch(`${base}/api/reference/${path}`);
      assert.equal(invalidResponse.status, 400, path);
    }
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('Reference test').setVersion('1').build());
    const operation = document.paths['/api/reference/{kind}'].get;
    assert.deepEqual(operation.responses['200'].content['application/json'].schema, { $ref: '#/components/schemas/ReferencePage' });
    assert.equal(document.components.schemas.ReferencePage.properties.items.items.$ref, '#/components/schemas/ReferenceItem');
    assert.deepEqual(operation.parameters.find((parameter) => parameter.name === 'kind').schema.enum, ['countries', 'cities', 'airports', 'attractions', 'currencies']);
    assert.equal(operation.parameters.find((parameter) => parameter.name === 'page').schema.minimum, 1);
  } finally {
    await app.close();
    await database.server.stop();
  }
});
