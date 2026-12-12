import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { before, after, test } from 'node:test';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import sharp from 'sharp';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { PUBLIC_AUTHOR_ITINERARIES } from '../dist/modules/itineraries/public-author-itineraries.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database, app, base, connection, author, reader, third, admin;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }
function auth(path, body) { return fetch(`${base}/api/auth/${path}`, { method: 'POST', headers, body: JSON.stringify(body) }); }
async function signIn(name, email) {
  const registered = await auth('register', { name, email, password: 'travel12345', consent: true });
  assert.equal(registered.status, 201);
  const actor = await registered.json();
  const login = await auth('login', { email, password: 'travel12345' });
  assert.equal(login.status, 200);
  return { id: actor.id, name, cookie: cookies(login) };
}
function call(method, path, body, user, key) {
  return fetch(`${base}/api${path}`, {
    method,
    headers: { ...headers, ...(user ? { Cookie: user.cookie } : {}), ...(key === undefined ? {} : { 'Idempotency-Key': key }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const json = async (response, status) => { const text = await response.text(); assert.equal(response.status, status, text); return text === '' ? null : JSON.parse(text); };
const key = () => `public-${randomUUID()}`;
const objectId = value => new Types.ObjectId(value);
const itineraries = () => connection.collection('itineraries');
const users = () => connection.collection('users');

/** A public itinerary of `user` with days in the given cities, created through the HTTP API. */
async function publicTrip(user, title, cityIds, countryCodes = ['EG', 'FR']) {
  const trip = await json(await call('POST', '/itineraries', { title, countryCodes, startDate: '2027-04-01' }, user, key()), 201);
  const days = [];
  for (const cityId of cityIds) days.push(await json(await call('POST', `/itineraries/${trip.id}/days`, { cityId }, user, key()), 201));
  await json(await call('PATCH', `/itineraries/${trip.id}`, { visibility: 'Public' }, user), 200);
  return { ...trip, days };
}
const search = (query, user) => call('GET', `/itineraries/public/search${query === '' ? '' : `?${query}`}`, undefined, user);
const titles = async (query, user) => (await json(await search(query, user), 200)).items.map(item => item.title).sort();

before(async () => {
  database = await startTestDatabase();
  app = await createApplication(readConfig(testEnvironment(database)));
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  connection = app.get(getConnectionToken());
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.models.Country.collection.insertMany([
    { _id: 'EG', name: 'Egypt', currencyCode: 'EGP' }, { _id: 'FR', name: 'France', currencyCode: 'EUR' }, { _id: 'IT', name: 'Italy', currencyCode: 'EUR' },
  ]);
  await connection.models.City.collection.insertMany([
    { _id: 'cairo', name: 'Cairo', countryCode: 'EG' }, { _id: 'paris', name: 'Paris', countryCode: 'FR' }, { _id: 'rome', name: 'Rome', countryCode: 'IT' },
  ]);
  await connection.models.SupportedCurrency.collection.insertMany([
    { _id: 'USD', name: 'US Dollar', fractionDigits: 2 }, { _id: 'EUR', name: 'Euro', fractionDigits: 2 }, { _id: 'EGP', name: 'Egyptian Pound', fractionDigits: 2 },
  ]);
  const today = new Date().toISOString().slice(0, 10);
  await connection.collection('exchangeRateSnapshots').insertOne({
    baseCurrency: 'USD', cacheDay: today, rateDate: new Date(`${today}T00:00:00Z`), fetchedAt: new Date(), provider: 'FXRatesAPI', createdAt: new Date(),
    rates: { USD: Types.Decimal128.fromString('1'), EUR: Types.Decimal128.fromString('0.5'), EGP: Types.Decimal128.fromString('50') },
  });
  author = await signIn('Ada Author', 'author@example.com');
  reader = await signIn('Rea Reader', 'reader@example.com');
  third = await signIn('Tom Third', 'third@example.com');
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' });
  admin = { cookie: cookies(login) };
});
after(async () => { if (app) await app.close(); if (database) await database.server.stop(); });

test('ITN-20/21 acceptance: private, hidden and deactivated-author itineraries are absent immediately', async () => {
  const shown = await publicTrip(author, 'Visibility shown', ['cairo']);
  const hidden = await publicTrip(author, 'Visibility hidden', ['cairo']);
  const privateTrip = await json(await call('POST', '/itineraries', { title: 'Visibility private', countryCodes: ['EG'], startDate: '2027-04-01' }, author, key()), 201);
  await itineraries().updateOne({ _id: objectId(hidden.id) }, { $set: { moderationState: 'Hidden' } });
  assert.deepEqual(await titles('keyword=Visibility'), ['Visibility shown']);
  assert.equal((await call('GET', `/itineraries/public/${hidden.id}`)).status, 404);
  assert.equal((await call('GET', `/itineraries/public/${privateTrip.id}`)).status, 404);
  const view = await json(await call('GET', `/itineraries/public/${shown.id}`), 200);
  assert.deepEqual([view.owner, view.visibility, view.days.length], [{ id: author.id, name: 'Ada Author' }, 'Public', 1]);
  await json(await call('PATCH', `/itineraries/${shown.id}`, { visibility: 'Private' }, author), 200);
  assert.deepEqual(await titles('keyword=Visibility'), [], 'setting Private removes it at once');
  assert.equal((await call('GET', `/itineraries/public/${shown.id}`)).status, 404);
  assert.equal((await call('POST', `/itineraries/${shown.id}/clone`, undefined, reader, key())).status, 404);
  await json(await call('PATCH', `/itineraries/${shown.id}`, { visibility: 'Public' }, author), 200);
  const gone = await signIn('Gone Author', 'gone@example.com');
  const goneTrip = await publicTrip(gone, 'Visibility gone author', ['cairo']);
  assert.deepEqual(await titles('keyword=Visibility'), ['Visibility gone author', 'Visibility shown']);
  await users().updateOne({ _id: objectId(gone.id) }, { $set: { status: 'Suspended' } });
  assert.deepEqual(await titles('keyword=Visibility'), ['Visibility gone author', 'Visibility shown'], 'suspension alone keeps content visible');
  await users().updateOne({ _id: objectId(gone.id) }, { $set: { status: 'Deactivated' } });
  const page = await json(await search('keyword=Visibility'), 200);
  assert.deepEqual([page.total, page.items.map(item => item.title)], [1, ['Visibility shown']], 'a deactivated author disappears before paging and from the total');
  assert.equal((await call('GET', `/itineraries/public/${goneTrip.id}`)).status, 404);
});

test('ITN-21: keyword search is a case-insensitive literal match on title, country and city, with inclusive filters', async () => {
  await publicTrip(author, 'Search Nile.Cruise', ['cairo', 'cairo', 'cairo'], ['EG']);
  await publicTrip(author, 'Search Weekend', ['paris'], ['FR']);
  await publicTrip(author, 'Search Grand Tour', ['cairo', 'paris', 'rome', 'rome'], ['EG', 'FR', 'IT']);
  assert.deepEqual(await titles('keyword=nile.cruise'), ['Search Nile.Cruise']);
  assert.deepEqual(await titles('keyword=Nile*'), [], 'regular-expression characters are literal');
  assert.deepEqual(await titles(`keyword=${encodeURIComponent('search n.le')}`), [], '"." does not match any character');
  assert.deepEqual(await titles('keyword=EGYP&minDays=3'), ['Search Grand Tour', 'Search Nile.Cruise'], 'country name');
  assert.deepEqual(await titles('keyword=pari&minDays=1'), ['Search Grand Tour', 'Search Weekend'], 'day city name');
  assert.deepEqual(await titles('keyword=Search&minDays=3&maxDays=3'), ['Search Nile.Cruise'], 'duration is inclusive');
  assert.deepEqual(await titles('keyword=Search&minDays=1&maxDays=1'), ['Search Weekend']);
  assert.deepEqual(await titles('keyword=Search&countryCode=IT'), ['Search Grand Tour']);
  assert.deepEqual(await titles('keyword=Search&cityId=paris'), ['Search Grand Tour', 'Search Weekend']);
  for (const query of ['minDays=5&maxDays=2', 'countryCode=XX', 'cityId=atlantis', 'minDays=-1', 'maxDays=61', 'page=0', 'keyword=', 'size=50']) {
    assert.equal((await search(query)).status, 400, query);
  }
});

test('ITN-21: search pages are ten long with the total counted after every filter', async () => {
  for (let index = 0; index < 12; index += 1) await publicTrip(third, `Paging trip ${String(index).padStart(2, '0')}`, ['rome'], ['IT']);
  const first = await json(await search('keyword=Paging'), 200);
  const second = await json(await search('keyword=Paging&page=2'), 200);
  assert.deepEqual([first.items.length, first.total, first.pageSize, second.items.length, second.total], [10, 12, 10, 2, 12]);
  assert.equal(new Set([...first.items, ...second.items].map(item => item.id)).size, 12);
  assert.ok(first.items.every(item => item.owner.name === 'Tom Third'));
});

test('ITN-21: guests read a public itinerary, its activities and budget; a signed-in viewer sees their currency', async () => {
  const trip = await publicTrip(author, 'Readable trip', ['cairo', 'paris']);
  const [cairo, paris] = trip.days;
  const activity = await json(await call('POST', `/itineraries/${trip.id}/days/${cairo.id}/activities`, { name: 'Museum', description: 'Entry', cost: { amount: '100', currency: 'EGP' } }, author, key()), 201);
  await json(await call('POST', `/itineraries/${trip.id}/days/${paris.id}/budgets`, { category: 'Food', amount: '10', currency: 'EUR' }, author, key()), 201);
  const view = await json(await call('GET', `/itineraries/public/${trip.id}`), 200);
  assert.deepEqual(view.days[0].activities, [activity.id]);
  const activities = await json(await call('GET', `/itineraries/public/${trip.id}/days/${cairo.id}/activities`), 200);
  assert.deepEqual([activities.total, activities.items[0].name, activities.items[0].cost], [1, 'Museum', { amount: '100', currency: 'EGP' }]);
  const guest = await json(await call('GET', `/itineraries/public/${trip.id}/budget-summary`), 200);
  assert.deepEqual([guest.currency, guest.total], ['EGP', '1100.00']);
  await users().updateOne({ _id: objectId(reader.id) }, { $set: { preferredCurrency: 'EUR' } });
  const signedIn = await json(await call('GET', `/itineraries/public/${trip.id}/budget-summary`, undefined, reader), 200);
  assert.deepEqual([signedIn.currency, signedIn.total], ['EUR', '11.00']);
  await users().updateOne({ _id: objectId(reader.id) }, { $set: { preferredCurrency: 'USD' } });
  for (const path of ['/itineraries/public/search', `/itineraries/public/${trip.id}`, `/itineraries/public/${trip.id}/days/${cairo.id}/activities`, `/itineraries/public/${trip.id}/budget-summary`]) {
    const stale = await fetch(`${base}/api${path}`, { headers: { ...headers, Cookie: '__Host-travel_access=not-a-session' } });
    assert.deepEqual([stale.status, (await stale.json()).code], [401, 'INVALID_SESSION'], `a supplied invalid session is rejected, never downgraded to a guest: ${path}`);
  }
  assert.equal((await call('GET', `/itineraries/public/${trip.id}/days/${new Types.ObjectId().toHexString()}/activities`)).status, 404);
  await json(await call('PATCH', `/itineraries/${trip.id}`, { visibility: 'Private' }, author), 200);
  for (const path of [`/itineraries/public/${trip.id}/days/${cairo.id}/activities`, `/itineraries/public/${trip.id}/budget-summary`]) assert.equal((await call('GET', path)).status, 404, path);
  assert.equal((await call('GET', `/itineraries/${trip.id}/budget-summary`, undefined, reader)).status, 404, 'owner routes stay owner-only');
});

test('ITN-12/21/GEN-08 activity images survive normal reads, edits and independent cloning', async () => {
  const trip = await publicTrip(author, 'Activity media trip', ['cairo']);
  const path = `/itineraries/${trip.id}/days/${trip.days[0].id}/activities`;
  const publicPath = `/itineraries/public/${trip.id}/days/${trip.days[0].id}/activities`;
  const input = { name: 'Museum', description: 'Photo stop' };
  const requestKey = key();
  const activity = await json(await call('POST', path, input, author, requestKey), 201);
  const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#203040' } }).png().toBuffer();
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'museum.png');
  const upload = await fetch(`${base}/api/activities/${activity.id}/images`, {
    method: 'POST', headers: { Cookie: author.cookie, Origin: headers.Origin }, body: form,
  });
  const image = await json(upload, 201);

  assert.deepEqual((await json(await call('GET', path, undefined, author), 200)).items[0].images, [image]);
  assert.deepEqual((await json(await call('GET', publicPath), 200)).items[0].images, [image]);
  assert.deepEqual((await json(await call('PATCH', `/activities/${activity.id}`, { name: 'New name' }, author), 200)).images, [image]);
  assert.deepEqual((await json(await call('POST', path, input, author, requestKey), 201)).images, [image]);

  const cloneKey = key();
  const clonePath = `/itineraries/${trip.id}/clone`;
  const clone = await json(await call('POST', clonePath, undefined, reader, cloneKey), 201);
  assert.equal(clone.visibility, 'Private');
  assert.equal((await json(await call('POST', clonePath, undefined, reader, cloneKey), 201)).id, clone.id);
  const cloneActivitiesPath = `/itineraries/${clone.id}/days/${clone.days[0].id}/activities`;
  const [clonedActivity] = (await json(await call('GET', cloneActivitiesPath, undefined, reader), 200)).items;
  assert.notEqual(clonedActivity.id, activity.id);
  assert.equal(clonedActivity.images.length, 1);
  const [clonedImage] = clonedActivity.images;
  assert.notEqual(clonedImage.id, image.id);
  assert.equal((await fetch(`${base}${clonedImage.url}`, { headers: { Cookie: author.cookie } })).status, 404);
  assert.equal((await fetch(`${base}/api/media/Activity/${clonedActivity.id}/${image.id}`, { headers: { Cookie: reader.cookie } })).status, 404);
  const originalAsset = await connection.collection('mediaAssets').findOne({ _id: objectId(image.id) });
  const clonedAsset = await connection.collection('mediaAssets').findOne({ _id: objectId(clonedImage.id) });
  assert.ok(clonedAsset.fileId.equals(originalAsset.fileId), 'the independent associations share one immutable file');

  await json(await call('DELETE', `/activities/${activity.id}/images/${image.id}`, { confirmed: true }, author), 204);
  assert.deepEqual((await json(await call('GET', publicPath), 200)).items[0].images, []);
  assert.equal((await fetch(`${base}${image.url}`)).status, 404);
  const surviving = await fetch(`${base}${clonedImage.url}`, { headers: { Cookie: reader.cookie } });
  assert.equal(surviving.status, 200);
  assert.deepEqual(Buffer.from(await surviving.arrayBuffer()), png);
  await json(await call('DELETE', `/activities/${clonedActivity.id}/images/${clonedImage.id}`, { confirmed: true }, reader), 204);
  assert.equal(await connection.collection('mediaFiles').findOne({ _id: originalAsset.fileId }), null);

});

test('ITN-21 acceptance: a clone is private, complete, independent and credits the root and immediate source', async () => {
  const source = await publicTrip(author, 'Clone source', ['cairo', 'paris']);
  const [cairo, paris] = source.days;
  await json(await call('POST', `/itineraries/${source.id}/days/${cairo.id}/activities`, { name: 'Pyramids', description: 'Sunrise', time: '06:00', cost: { amount: '5', currency: 'USD' } }, author, key()), 201);
  await json(await call('POST', `/itineraries/${source.id}/days/${paris.id}/budgets`, { category: 'Accommodation', amount: '80.50', currency: 'EUR', description: 'Hotel' }, author, key()), 201);
  await json(await call('POST', `/itineraries/${source.id}/transport-costs`, { dayId: paris.id, mode: 'Flight', fromCityId: 'cairo', toCityId: 'paris', amount: '200', currency: 'USD' }, author, key()), 201);
  assert.equal((await call('POST', `/itineraries/${source.id}/clone`, undefined, undefined, key())).status, 401);
  assert.equal((await call('POST', `/itineraries/${source.id}/clone`, undefined, admin, key())).status, 403);
  const clone = await json(await call('POST', `/itineraries/${source.id}/clone`, undefined, reader, key()), 201);
  assert.deepEqual([clone.visibility, clone.owner, clone.title, clone.startDate, clone.days.length], ['Private', { id: reader.id, name: 'Rea Reader' }, 'Clone source', '2027-04-01', 2]);
  assert.deepEqual(clone.cloneAttribution, { originalItineraryId: source.id, originalAuthor: { id: author.id, name: 'Ada Author' }, sourceItineraryId: source.id, sourceAuthor: { id: author.id, name: 'Ada Author' } });
  assert.notDeepEqual(clone.days.map(day => day.id), [cairo.id, paris.id], 'days get new identities');
  assert.deepEqual(clone.days.map(day => [day.cityId, day.date]), [['cairo', '2027-04-01'], ['paris', '2027-04-02']]);
  const copied = await json(await call('GET', `/itineraries/${clone.id}/days/${clone.days[0].id}/activities`, undefined, reader), 200);
  assert.deepEqual(copied.items.map(item => [item.name, item.time, item.cost, item.dayId]), [['Pyramids', '06:00', { amount: '5', currency: 'USD' }, clone.days[0].id]]);
  const budgets = await json(await call('GET', `/itineraries/${clone.id}/days/${clone.days[1].id}/budgets`, undefined, reader), 200);
  assert.deepEqual(budgets.items.map(item => [item.amount, item.currency, item.description]), [['80.50', 'EUR', 'Hotel']]);
  const transport = await json(await call('GET', `/itineraries/${clone.id}/transport-costs`, undefined, reader), 200);
  assert.deepEqual(transport.items.map(item => [item.mode, item.dayId]), [['Flight', clone.days[1].id]]);
  assert.equal((await search('keyword=Clone%20source').then(response => response.json())).total, 1, 'the private clone is not public');
  await json(await call('PATCH', `/itineraries/${clone.id}`, { title: 'My copy' }, reader), 200);
  await json(await call('PATCH', `/activities/${copied.items[0].id}`, { name: 'Changed' }, reader), 200);
  const sourceActivities = await json(await call('GET', `/itineraries/public/${source.id}/days/${cairo.id}/activities`), 200);
  assert.deepEqual([(await json(await call('GET', `/itineraries/public/${source.id}`), 200)).title, sourceActivities.items[0].name], ['Clone source', 'Pyramids'], 'editing the clone leaves the source alone');
  await json(await call('PATCH', `/itineraries/${clone.id}`, { visibility: 'Public' }, reader), 200);
  const second = await json(await call('POST', `/itineraries/${clone.id}/clone`, undefined, third, key()), 201);
  assert.deepEqual(second.cloneAttribution, { originalItineraryId: source.id, originalAuthor: { id: author.id, name: 'Ada Author' }, sourceItineraryId: clone.id, sourceAuthor: { id: reader.id, name: 'Rea Reader' } });
  assert.equal((await call('DELETE', `/itineraries/${source.id}`, { confirmed: true }, author)).status, 204);
  const afterDelete = await json(await call('GET', `/itineraries/${clone.id}`, undefined, reader), 200);
  assert.deepEqual([afterDelete.days.length, afterDelete.cloneAttribution.originalAuthor.name], [2, 'Ada Author'], 'deleting the source leaves clones intact');
  await users().updateOne({ _id: objectId(author.id) }, { $set: { status: 'Deactivated' } });
  const credited = await json(await call('GET', `/itineraries/${second.id}`, undefined, third), 200);
  assert.deepEqual(credited.cloneAttribution.originalAuthor, { id: null, name: 'Deleted user' }, 'a deactivated root creator shows as Deleted user');
  await users().updateOne({ _id: objectId(author.id) }, { $set: { status: 'Active' } });
});

test('ITN-21: clone retries are idempotent and clone history lists only your own clones', async () => {
  const source = await publicTrip(author, 'Retry source', ['rome'], ['IT']);
  const other = await publicTrip(author, 'Retry other', ['rome'], ['IT']);
  const retryKey = key();
  const first = await json(await call('POST', `/itineraries/${source.id}/clone`, undefined, reader, retryKey), 201);
  const again = await json(await call('POST', `/itineraries/${source.id}/clone`, undefined, reader, retryKey), 201);
  assert.equal(again.id, first.id);
  assert.equal((await call('POST', `/itineraries/${other.id}/clone`, undefined, reader, retryKey)).status, 409);
  const theirs = await json(await call('POST', `/itineraries/${source.id}/clone`, undefined, third, retryKey), 201);
  assert.notEqual(theirs.id, first.id, 'the same key is independent per owner');
  const mine = await json(await call('GET', `/itineraries/${source.id}/clones`, undefined, reader), 200);
  assert.deepEqual([mine.total, mine.items.map(item => item.id)], [1, [first.id]]);
  assert.equal((await call('DELETE', `/itineraries/${first.id}`, { confirmed: true }, reader)).status, 204);
  assert.deepEqual([(await call('POST', `/itineraries/${source.id}/clone`, undefined, reader, retryKey)).status], [410]);
  assert.equal((await connection.collection('itineraryChildCreationRecords').countDocuments({ kind: 'Clone', idempotencyKey: retryKey })), 2);
});

test('ITN-21: cloning racing a privacy change never yields a clone of a private itinerary', async () => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const source = await publicTrip(author, `Race source ${attempt}`, ['cairo', 'cairo']);
    const revisionBefore = (await itineraries().findOne({ _id: objectId(source.id) })).revision;
    const [cloned, privacy] = await Promise.all([
      call('POST', `/itineraries/${source.id}/clone`, undefined, reader, key()),
      call('PATCH', `/itineraries/${source.id}`, { visibility: 'Private' }, author),
    ]);
    assert.ok([201, 404, 409].includes(cloned.status), `clone answered ${cloned.status}`);
    assert.ok([200, 409].includes(privacy.status), `privacy change answered ${privacy.status}`);
    const stored = await itineraries().findOne({ _id: objectId(source.id) });
    const clones = await itineraries().countDocuments({ 'cloneAttribution.sourceItineraryId': objectId(source.id) });
    // The clone guard writes the source revision, so a clone and a privacy change can never both commit unnoticed:
    // each successful operation adds exactly one, and a clone after the change commits would have seen it Private.
    const expected = revisionBefore + (privacy.status === 200 ? 1 : 0) + (cloned.status === 201 ? 1 : 0);
    assert.equal(stored.revision, expected, 'every committed clone went through the source guard');
    assert.equal(clones, cloned.status === 201 ? 1 : 0);
  }
});

test('BLG-12/ITN-21: listPublicByAuthor pages only an active author\'s public, visible itineraries for other domains', async () => {
  const writer = await signIn('Wen Writer', 'writer@example.com');
  const listing = app.get(PUBLIC_AUTHOR_ITINERARIES);
  for (let index = 1; index <= 11; index += 1) await publicTrip(writer, `Writer trip ${index}`, ['paris']);
  const hidden = await publicTrip(writer, 'Writer hidden', ['paris']);
  await itineraries().updateOne({ _id: objectId(hidden.id) }, { $set: { moderationState: 'Hidden' } });
  await json(await call('POST', '/itineraries', { title: 'Writer private', countryCodes: ['FR'], startDate: '2027-04-01' }, writer, key()), 201);
  await publicTrip(author, 'Someone else public', ['paris']);

  const first = await listing.listPublicByAuthor(writer.id, 1);
  const second = await listing.listPublicByAuthor(writer.id, 2);
  assert.deepEqual([first.page, first.pageSize, first.total, first.items.length], [1, 10, 11, 10]);
  assert.deepEqual([second.page, second.total, second.items.length], [2, 11, 1]);
  assert.equal(first.items[0].title, 'Writer trip 11', 'newest first, like public search');
  const listed = [...first.items, ...second.items];
  assert.deepEqual(listed.map(item => item.title).sort(), Array.from({ length: 11 }, (_, index) => `Writer trip ${index + 1}`).sort(), 'no private, hidden or other author\'s itinerary');
  assert.ok(listed.every(item => item.owner.id === writer.id && item.visibility === 'Public'));

  await users().updateOne({ _id: objectId(writer.id) }, { $set: { status: 'Suspended' } });
  assert.equal((await listing.listPublicByAuthor(writer.id, 1)).total, 11, 'suspension alone keeps public itineraries visible');
  await users().updateOne({ _id: objectId(writer.id) }, { $set: { status: 'Deactivated' } });
  assert.deepEqual(await listing.listPublicByAuthor(writer.id, 1), { items: [], page: 1, pageSize: 10, total: 0 }, 'a deactivated author lists nothing');
  await users().updateOne({ _id: objectId(writer.id) }, { $set: { status: 'Active' } });

  await assert.rejects(listing.listPublicByAuthor(new Types.ObjectId().toHexString(), 1), error => error.getStatus() === 404 && error.getResponse().code === 'AUTHOR_NOT_FOUND');
  await assert.rejects(listing.listPublicByAuthor('not-an-id', 1), error => error.getStatus() === 400);
  for (const page of [0, 1.5, 214748365]) await assert.rejects(listing.listPublicByAuthor(writer.id, page), error => error.getStatus() === 400, `page ${page}`);
});

test('ITN-20/21 OpenAPI: public, clone and clone-history routes document catalog-shaped responses and their errors', async () => {
  const openapi = await (await fetch(`${base}/api/openapi.json`)).json();
  const schemas = openapi.components.schemas;
  const refName = schema => schema?.$ref?.split('/').pop();
  const routes = [
    ['/api/itineraries/public/search', 'get', '200', 'ItineraryPageDto', ['400', '401', '403']],
    ['/api/itineraries/public/{id}', 'get', '200', 'ItineraryDto', ['400', '401', '403', '404']],
    ['/api/itineraries/public/{id}/days/{dayId}/activities', 'get', '200', 'ActivityPageDto', ['400', '401', '403', '404']],
    ['/api/itineraries/public/{id}/budget-summary', 'get', '200', 'BudgetSummaryDto', ['400', '401', '403', '404', '409', '503']],
    ['/api/itineraries/{id}/clone', 'post', '201', 'ItineraryDto', ['400', '401', '403', '404', '409', '410']],
    ['/api/itineraries/{id}/clones', 'get', '200', 'ItineraryPageDto', ['400', '401', '403']],
  ];
  for (const [path, method, success, dto, errors] of routes) {
    const responses = openapi.paths[path][method].responses;
    assert.equal(refName(responses[success].content?.['application/json']?.schema), dto, `${method.toUpperCase()} ${path} ${success} has a response schema`);
    for (const status of errors) assert.equal(refName(responses[status]?.content?.['application/json']?.schema), 'ErrorResponseDto', `${method.toUpperCase()} ${path} documents ${status}`);
  }
  assert.match(openapi.paths['/api/itineraries/public/{id}'].get.responses['401'].description, /INVALID_SESSION/);
  assert.match(openapi.paths['/api/itineraries/{id}/clone'].post.responses['410'].description, /GONE/);
  assert.match(openapi.paths['/api/itineraries/public/{id}/budget-summary'].get.responses['503'].description, /FX_RATES_UNAVAILABLE/);
  // The owning API catalog and the generated documents must agree on every field and required list, nested shapes included.
  const catalog = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/api/foundation-contracts.json', import.meta.url)), 'utf8'));
  const pairs = [['ItineraryPage', 'ItineraryPageDto'], ['Itinerary', 'ItineraryDto'], ['Author', 'ItineraryAuthorDto'], ['Day', 'ItineraryDayDto'], ['CloneAttribution', 'CloneAttributionDto'],
    ['ActivityPage', 'ActivityPageDto'], ['Activity', 'ActivityDto'], ['Cost', 'ActivityCostDto'], ['Media', 'ActivityImageDto'],
    ['BudgetSummary', 'BudgetSummaryDto'], ['CategoryTotal', 'CategoryTotalDto'], ['DayTotal', 'DayTotalDto'], ['CityGroup', 'CityGroupTotalDto']];
  for (const [catalogShape, swaggerShape] of pairs) {
    const contract = catalog.$defs[catalogShape];
    const generated = schemas[swaggerShape];
    assert.ok(generated, `${swaggerShape} is generated`);
    assert.deepEqual(Object.keys(generated.properties).sort(), Object.keys(contract.properties).sort(), `${swaggerShape} fields match catalog ${catalogShape}`);
    assert.deepEqual([...(generated.required ?? [])].sort(), [...contract.required].sort(), `${swaggerShape} required fields match catalog ${catalogShape}`);
  }
  assert.equal(schemas.ItineraryDto.properties.cloneAttribution.nullable, true);
  assert.equal(schemas.ItineraryAuthorDto.properties.id.nullable, true);
});

test('ITN-21/ACC-10: on public routes only an absent access cookie is a guest; any supplied credential is authenticated', async () => {
  const trip = await publicTrip(author, 'Cookie matrix trip', ['cairo']);
  const routes = ['/itineraries/public/search', `/itineraries/public/${trip.id}`, `/itineraries/public/${trip.id}/days/${trip.days[0].id}/activities`, `/itineraries/public/${trip.id}/budget-summary`];
  const withCookie = (path, cookie) => fetch(`${base}/api${path}`, { headers: { ...headers, ...(cookie === null ? {} : { Cookie: cookie }) } });
  const expectStatus = async (cookie, status, code, label) => {
    for (const path of routes) {
      const response = await withCookie(path, cookie);
      const body = await response.json();
      assert.deepEqual([response.status, status === 200 ? status : body.code], [status, status === 200 ? 200 : code], `${label}: ${path}`);
    }
  };
  await expectStatus(null, 200, null, 'absent cookie is a guest');
  assert.equal((await (await withCookie(`/itineraries/public/${trip.id}/budget-summary`, null)).json()).currency, 'EGP', 'a guest sees EGP');
  await expectStatus('__Host-travel_access=', 401, 'AUTH_REQUIRED', 'a present empty cookie is rejected');
  await expectStatus('__Host-travel_access=not-a-session', 401, 'INVALID_SESSION', 'a malformed cookie is rejected');
  const leaving = await signIn('Lee Leaving', 'leaving@example.com');
  assert.equal((await call('POST', '/auth/logout', {}, leaving)).status, 204);
  await expectStatus(leaving.cookie, 401, 'SESSION_EXPIRED', 'a revoked session is rejected');
  const expiring = await signIn('Exa Expiring', 'expiring@example.com');
  const accessToken = expiring.cookie.split('; ').find(part => part.startsWith('__Host-travel_access=')).slice('__Host-travel_access='.length);
  const claims = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf8'));
  await expectStatus(expiring.cookie, 200, null, 'the live session reads before it expires');
  // Same session, signed with the application's own key and 300-second lifetime but issued ten minutes ago: a
  // genuinely expired access credential, equivalent to waiting past its lifetime.
  const expiredToken = await app.get(JwtService, { strict: false }).signAsync({ sub: claims.sub, sid: claims.sid, iat: Math.floor(Date.now() / 1000) - 600 });
  await expectStatus(`__Host-travel_access=${expiredToken}`, 401, 'ACCESS_EXPIRED', 'an expired access credential is rejected');
  await connection.collection('authSessions').updateOne({ _id: objectId(claims.sid) }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  await expectStatus(expiring.cookie, 401, 'SESSION_EXPIRED', 'a session past its idle expiry is rejected');
  const suspended = await signIn('Sue Suspended', 'suspended@example.com');
  await users().updateOne({ _id: objectId(suspended.id) }, { $set: { status: 'Suspended' } });
  await expectStatus(suspended.cookie, 403, 'ACCOUNT_SUSPENDED', 'a suspended viewer is rejected');
  const temporary = await signIn('Tem Temporary', 'temporary@example.com');
  await users().updateOne({ _id: objectId(temporary.id) }, { $set: { mustChangePassword: true } });
  await expectStatus(temporary.cookie, 403, 'PASSWORD_CHANGE_REQUIRED', 'a temporary-password session must change its password first');
  await users().updateOne({ _id: objectId(reader.id) }, { $set: { preferredCurrency: 'EUR' } });
  assert.equal((await (await withCookie(`/itineraries/public/${trip.id}/budget-summary`, reader.cookie)).json()).currency, 'EUR', 'a valid viewer keeps their preferred currency');
  await users().updateOne({ _id: objectId(reader.id) }, { $set: { preferredCurrency: 'USD' } });
});

test('ITN-21/ACC-12: a clone never commits after the source author\'s deactivation wins the race; suspended authors stay cloneable', async () => {
  const suspendedAuthor = await signIn('Sam Suspended', 'sam-suspended@example.com');
  const stillPublic = await publicTrip(suspendedAuthor, 'Suspended author source', ['cairo']);
  await users().updateOne({ _id: objectId(suspendedAuthor.id) }, { $set: { status: 'Suspended' } });
  const allowed = await json(await call('POST', `/itineraries/${stillPublic.id}/clone`, undefined, reader, key()), 201);
  assert.equal(allowed.cloneAttribution.sourceAuthor.id, suspendedAuthor.id, 'a suspended author remains publicly visible and cloneable');

  const leaving = await signIn('Dee Deactivating', 'deactivating@example.com');
  const source = await publicTrip(leaving, 'Deactivation race source', ['cairo']);
  const accounts = app.get(AccountsService);
  const original = accounts.guardPublicAuthor;
  let reachGuard; const reached = new Promise(resolve => { reachGuard = resolve; });
  let releaseGuard; const released = new Promise(resolve => { releaseGuard = resolve; });
  let guardCalls = 0;
  // Synchronization barrier: the clone transaction (already holding its snapshot and the itinerary guard) pauses as it
  // reaches the author guard; the competing account-state update commits first; then the clone resumes.
  accounts.guardPublicAuthor = async function (...args) {
    guardCalls += 1;
    if (guardCalls === 1) { reachGuard(); await released; }
    return original.apply(this, args);
  };
  const cloneKey = key();
  try {
    const pending = call('POST', `/itineraries/${source.id}/clone`, undefined, reader, cloneKey);
    await reached;
    // An isolated equivalent of the ACC-LIFECYCLE deactivation write (status, revision and eligibility evidence).
    await users().updateOne({ _id: objectId(leaving.id) }, { $set: { status: 'Deactivated', eligibilityChangedAt: new Date() }, $inc: { revision: 1, eligibilityEpoch: 1 } });
    releaseGuard();
    const response = await pending;
    assert.deepEqual([response.status, (await response.json()).code], [404, 'NOT_FOUND'], 'concealed like a missing itinerary');
  } finally { accounts.guardPublicAuthor = original; }
  assert.ok(guardCalls >= 2, 'the conflicting transaction retried and rechecked the author');
  assert.equal(await itineraries().countDocuments({ 'cloneAttribution.sourceItineraryId': objectId(source.id) }), 0, 'no clone committed');
  assert.equal(await connection.collection('itineraryChildCreationRecords').countDocuments({ ownerId: objectId(reader.id), idempotencyKey: cloneKey }), 0, 'no clone-creation record committed');
});

test('BLG-12: author page independently pages real public posts and itineraries', async () => {
  const writer = await signIn('Page Writer', 'page-writer@example.com');
  for (let index = 1; index <= 11; index += 1) {
    await json(await call('POST', '/posts', { title: `Page post ${index}`, body: 'Travel story', tags: [], publicationStatus: 'Published' }, writer, key()), 201);
  }
  const shown = await publicTrip(writer, 'Page public itinerary', ['paris']);
  await json(await call('POST', '/itineraries', { title: 'Page private itinerary', countryCodes: ['FR'], startDate: '2027-04-01' }, writer, key()), 201);
  const page = await json(await call('GET', `/authors/${writer.id}?postsPage=2&itinerariesPage=1`), 200);
  assert.deepEqual([page.posts.page, page.posts.total, page.posts.items.length], [2, 11, 1]);
  assert.deepEqual([page.itineraries.page, page.itineraries.total, page.itineraries.items.map(item => item.id)], [1, 1, [shown.id]]);
  await users().updateOne({ _id: objectId(writer.id) }, { $set: { status: 'Suspended' } });
  assert.equal((await call('GET', `/authors/${writer.id}`)).status, 200);
  await users().updateOne({ _id: objectId(writer.id) }, { $set: { status: 'Deactivated' } });
  assert.equal((await call('GET', `/authors/${writer.id}`)).status, 404);
});

test('ITN-12/GEN-08 an activity takes five images, rejects the sixth, and only its owner can attach or remove', async () => {
  const trip = await publicTrip(author, 'Activity image limit trip', ['cairo']);
  const path = `/itineraries/${trip.id}/days/${trip.days[0].id}/activities`;
  const publicPath = `/itineraries/public/${trip.id}/days/${trip.days[0].id}/activities`;
  const activity = await json(await call('POST', path, { name: 'Gallery', description: 'Five photos' }, author, key()), 201);
  const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#405060' } }).png().toBuffer();
  const upload = user => {
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), 'gallery.png');
    return fetch(`${base}/api/activities/${activity.id}/images`, { method: 'POST', headers: { Cookie: user.cookie, Origin: headers.Origin }, body: form });
  };
  const remove = (user, imageId) => call('DELETE', `/activities/${activity.id}/images/${imageId}`, { confirmed: true }, user);
  const publicImages = async () => (await json(await call('GET', publicPath), 200)).items[0].images;
  const expectCode = async (response, status, code) => assert.equal((await json(response, status)).code, code);

  const images = [];
  for (let index = 0; index < 5; index += 1) images.push(await json(await upload(author), 201));
  assert.equal((await publicImages()).length, 5);
  await expectCode(await upload(author), 409, 'IMAGE_LIMIT_REACHED');
  assert.equal((await publicImages()).length, 5, 'a rejected sixth upload attaches nothing');

  await expectCode(await upload(reader), 403, 'MEDIA_FORBIDDEN');
  await expectCode(await remove(reader, images[0].id), 403, 'MEDIA_FORBIDDEN');
  assert.deepEqual((await publicImages()).map(image => image.id), images.map(image => image.id), 'a non-owner changes nothing');
  assert.equal((await fetch(`${base}${images[0].url}`)).status, 200);

  await json(await remove(author, images[0].id), 204);
  assert.equal((await publicImages()).length, 4);
  assert.equal((await fetch(`${base}${images[0].url}`)).status, 404);
  await json(await upload(author), 201);
  assert.equal((await publicImages()).length, 5, 'removal frees exactly one slot');
});
