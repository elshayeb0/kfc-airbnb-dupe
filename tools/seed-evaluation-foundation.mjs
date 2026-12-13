import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import { AccountsService } from '../apps/api/dist/modules/accounts/accounts.service.js';
import { createApplication } from '../apps/api/dist/bootstrap.js';
import { APP_CONFIG, readConfig } from '../apps/api/dist/platform/config.js';
import { initializeEvaluationIdentity, readEvaluationIdentity, assertEvaluationIdentityReady } from '../apps/api/dist/setup/evaluation/identity.js';
import { assertSetupReady, setupCollections, assertFlightModificationIndexesReady } from '../apps/api/dist/setup/model-registry.js';
import { seedReferenceData } from '../apps/api/dist/setup/reference-seed.js';
import { startTestDatabase, testEnvironment } from '../apps/api/test/helpers.mjs';

const DATE = '2026-12-14';
const HASH = 'c0097c4eda19e18ae0b0524c17deb0d0947630c97e1094bd860e5b47c4414a90';
const TRAVELLERS = ['U1','U2','U3','U4','U5','U6','U7'];
const ASSIGNMENTS = {M1:['Airline','AL1'], M2:['Airline','AL2'], M3:['Hotel','H1'], M4:['Hotel','H2'], M5:['Airline','AL4']};
const IDS = ['A1',...TRAVELLERS,...Object.keys(ASSIGNMENTS)];
const INITIAL = {aeroEvaluationIdentity:1,countries:8,cities:8,airports:8,attractions:8,supportedCurrencies:7};
const TIERS = [{daysBefore:7,refundPercentage:100},{daysBefore:3,refundPercentage:50},{daysBefore:1,refundPercentage:20}];
const AIRLINES = {AL1:{name:'AERO Evaluation Airline One',code:'AE1'},AL2:{name:'AERO Evaluation Airline Two',code:'AE2'},AL4:{name:'AERO Evaluation Airline Four',code:'AE4'}};
const HOTELS = {H1:{name:'AERO Evaluation Cairo Main',address:'Evaluation address H1, Cairo',description:'Synthetic coursework provider H1',cityId:'cairo',countryCode:'EG',starClass:4,amenities:['Wi-Fi','Breakfast','Pool']},H2:{name:'AERO Evaluation Cairo Unrated',address:'Evaluation address H2, Cairo',description:'Synthetic coursework provider H2',cityId:'cairo',countryCode:'EG',starClass:3,amenities:['Wi-Fi']}};
const password = () => 'Aero1-' + randomBytes(24).toString('base64url');
export function foundationCredentials() {
  return Object.fromEntries(IDS.map(id=>[id,{email:`aero-eval-${id.toLowerCase()}@example.com`,password:password(),...(id.startsWith('M')?{temporaryPassword:password()}:{})}]));
}
async function counts(connection) {
  const all = await connection.db.listCollections({}, {nameOnly:true}).toArray();
  return Object.fromEntries(await Promise.all(all.map(async ({name})=>[name,await connection.db.collection(name).countDocuments({})])));
}
const nonempty = c => Object.fromEntries(Object.entries(c).filter(([,n])=>n>0));

// First-pass foundation only. No reset, adoption, payment or live provider operations.
// Rehearsal CLI below is the only enabled entry point. Live execution needs a separately reviewed wrapper.
export async function seedFoundation({app, expected, credentials, origin}) {
  // Verify the actual application connection, not an unrelated preflight connection.
  const connection=app.get(getConnectionToken());
  const config=app.get(APP_CONFIG);
  assert.equal(config.database.name,expected.databaseName);
  assert.equal(config.environment,'development');
  assert.equal(config.stripeSecretKey,null); assert.equal(config.stripeWebhookSecret,null);
  assert.equal(config.fxRatesApiKey,null); assert.equal(config.identity.enabled,false);
  assert.equal(config.googleAuth.enabled,false);
  assert.equal(config.flightModificationRuntimeEnabled,false);
  assert.equal(config.flightModificationAcceptance,false);
  assert.equal(config.webOrigin,origin);
  assert.equal(expected.date,DATE); assert.equal(expected.generation,1); assert.equal(expected.manifestHash,HASH);
  await assertEvaluationIdentityReady(connection,expected);
  await assertSetupReady(connection);
  const before=await counts(connection);
  assert.equal(Object.keys(before).length,57);
  assert.deepEqual(nonempty(before),INITIAL,'Foundation requires identity/reference-only database; no automatic recovery');
  assert.deepEqual(Object.keys(credentials).sort(),[...IDS].sort());
  const url = new URL(await app.getUrl());
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname));
  const base = url.origin+'/api';
  let stage='start';
  const actors={}, providers={}, cookies=new Map();
  async function call(id,method,path,body,status,key) {
    stage = `${id??'guest'} ${method} ${path}`;
    const response = await fetch(base+path,{method,headers:{Origin:origin,...(id&&cookies.has(id)?{Cookie:cookies.get(id)}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':`aero-eval-g1-${key}`}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000)});
    const raw=await response.text(); let data=null;
    if(raw) {try {data=JSON.parse(raw);} catch {/* status check remains authoritative */}}
    if(response.status!==status) throw new Error(`${stage}: expected ${status}; actual ${response.status}; code ${typeof data?.code==='string'?data.code:'none'}`);
    if(id&&path==='/auth/login'&&status===200) {
      const cookie=response.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
      assert.ok(cookie.includes('__Host-travel_access='),'Access cookie absent');cookies.set(id,cookie);
    }
    return data;
  }
  async function login(id,pass=credentials[id].password) {
    cookies.delete(id);
    const actor=await call(id,'POST','/auth/login',{email:credentials[id].email,password:pass},200);
    assert.equal(actor.id,actors[id]?.id??actor.id);
    return actor;
  }
  async function logout(id) { if(cookies.has(id)) {await call(id,'POST','/auth/logout',{},204); cookies.delete(id);} }
  function verifyActor(actor,id,role,assignment=null) {
    assert.equal(actor.role,role,`${id} role`); assert.equal(actor.status,'Active');
    assert.equal(actor.preferredCurrency,'EGP'); assert.equal(actor.mustChangePassword,false);
    assert.deepEqual(actor.moderatorAssignment,assignment); assert.match(actor.id,/^[a-f0-9]{24}$/);
  }
  try {
    stage='A1 owner seed';
    actors.A1=await app.get(AccountsService).seedAdministrator(credentials.A1.email,credentials.A1.password);
    verifyActor(await login('A1'),'A1','Administrator');
    await logout('A1');
    for(const id of TRAVELLERS) {
      actors[id]=await call(null,'POST','/auth/register',{name:`Evaluation ${id}`,email:credentials[id].email,password:credentials[id].password,consent:true},201);
      verifyActor(await login(id),id,'RegisteredUser');
      const profile=await call(id,'GET','/users/me',undefined,200);
      assert.equal(profile.preferredCurrency,'EGP'); assert.equal(profile.id,actors[id].id);
      await logout(id);
    }
    console.log('PASS: A1 and U1-U7 created through owning account operations; EGP defaults');
    for(const [id,input] of Object.entries(AIRLINES)) {
      await login('A1'); providers[id]=await call('A1','POST','/airlines',input,201,id);
      assert.equal(providers[id].status,'Active'); assert.equal(providers[id].code,input.code);
      // The actual create contract must replay a stable provider identity.
      const replay=await call('A1','POST','/airlines',input,201,id);assert.equal(replay.id,providers[id].id);
      await logout('A1');
    }
    for(const [id,input] of Object.entries(HOTELS)) {
      await login('A1');providers[id]=await call('A1','POST','/hotels',input,201,id);
      assert.equal(providers[id].status,'Active');assert.equal(providers[id].cityId,'cairo');
      const replay=await call('A1','POST','/hotels',input,201,id);assert.equal(replay.id,providers[id].id);
      await logout('A1');
    }
    for(const [id,[kind,provider]] of Object.entries(ASSIGNMENTS)) {
      await login('A1');const role=kind+'Moderator';const providerId=providers[provider].id;
      actors[id]=await call('A1','POST','/admin/moderators',{name:`Evaluation ${id}`,email:credentials[id].email,role,providerId,temporaryPassword:credentials[id].temporaryPassword},201,id);
      await logout('A1');
      const temp=await login(id,credentials[id].temporaryPassword);assert.equal(temp.mustChangePassword,true);
      await call(id,'PATCH','/auth/change-password',{currentPassword:credentials[id].temporaryPassword,newPassword:credentials[id].password},204);
      verifyActor(await login(id),id,role,{kind,providerId});
      if(kind==='Airline') {
        await call(id,'PUT',`/airlines/${providerId}/baggage-policy`,{extraBagUnitPriceMinor:20000,maxExtraBagCount:2},200);
        const v=await call(id,'PUT',`/airlines/${providerId}/cancellation-policy`,{tiers:TIERS},200);
        assert.equal(v.bookable,true);assert.equal(v.baggagePolicy.extraBagUnitPriceMinor,20000);assert.equal(v.baggagePolicy.maxExtraBagCount,2);
        assert.deepEqual([...v.cancellationPolicy.tiers].sort((a,b)=>b.daysBefore-a.daysBefore),TIERS);
      } else {
        const v=await call(id,'PUT',`/hotels/${providerId}/policies`,{checkInTime:'14:00',checkOutTime:'12:00',tiers:TIERS},200);
        assert.equal(v.policies.checkInTime,'14:00');assert.equal(v.policies.checkOutTime,'12:00');
        assert.deepEqual([...v.policies.tiers].sort((a,b)=>b.daysBefore-a.daysBefore),TIERS);
      }
      await logout(id);
      console.log('PASS:',id,'assigned only to',provider,'and temporary password replaced');
    }
    await login('M1');await call('M1','PUT',`/airlines/${providers.AL2.id}/baggage-policy`,{extraBagUnitPriceMinor:20000,maxExtraBagCount:2},403);await logout('M1');
    await login('M3');await call('M3','PUT',`/hotels/${providers.H2.id}/policies`,{checkInTime:'14:00',checkOutTime:'12:00',tiers:TIERS},403);await logout('M3');
    await login('A1');const suspended=await call('A1','PATCH',`/admin/accounts/${actors.U3.id}/suspend`,{confirmed:true,reason:'University evaluation U3 suspended fixture'},200);
    assert.equal(suspended.status,'Suspended');
    await call('U3','POST','/auth/login',{email:credentials.U3.email,password:credentials.U3.password},403);
    const p1=await call('A1','GET','/admin/accounts?page=1',undefined,200),p2=await call('A1','GET','/admin/accounts?page=2',undefined,200);
    assert.equal(p1.total,13);assert.equal(p2.total,13);assert.equal(p1.items.length,10);assert.equal(p2.items.length,3);
    assert.deepEqual([...p1.items,...p2.items].map(x=>x.id).sort(),Object.values(actors).map(x=>x.id).sort());
    await logout('A1');
    const users=await connection.db.collection('users').find({},{projection:{emailNormalized:1,role:1,status:1,preferredCurrency:1,mustChangePassword:1,failedLoginCount:1,lockedUntil:1,moderatorAssignment:1}}).toArray();
    assert.equal(users.length,13);
    for(const id of IDS) {
      const u=users.find(x=>x.emailNormalized===credentials[id].email);assert.ok(u,`${id} missing`);
      assert.equal(u.status,id==='U3'?'Suspended':'Active');assert.equal(u.preferredCurrency,'EGP');assert.equal(u.mustChangePassword,false);
      if(id==='U4'){assert.equal(u.failedLoginCount,0);assert.equal(u.lockedUntil,null);}
      if(ASSIGNMENTS[id]){const [kind,p]=ASSIGNMENTS[id];assert.equal(u.moderatorAssignment.kind,kind);assert.equal(String(u.moderatorAssignment.providerId),providers[p].id);}
    }
    const after=await counts(connection);
    for(const name of Object.keys(INITIAL)) assert.equal(after[name],before[name],`Reference count changed: ${name}`);
    for(const name of ['flightBookings','hotelBookings','payments','refunds','flightModifications']) {assert.ok(Object.hasOwn(after,name));assert.equal(after[name],0,`${name} must remain empty`);}
    assert.equal(after.users,13);assert.equal(after.airlines,3);assert.equal(after.hotels,2);assert.equal(Object.keys(after).length,57);
    console.log('PASS: U3 suspended, U4 deliberately unlocked, 13 accounts across two pages, cross-provider writes denied');
    console.log('PASS: no booking/payment/refund/modification records; official reference counts unchanged');
    return {accounts:Object.fromEntries(Object.entries(actors).map(([id,a])=>[id,a.id])),providers:Object.fromEntries(Object.entries(providers).map(([id,p])=>[id,p.id])),counts:{accounts:13,airlines:3,hotels:2},pending:['AL1 logo','H1 photos','rooms and flights','account ownership graphs','U4 lock','S1 idle session','NEW-MOD/AL3/H3 live only','genuine financial/lifecycle evidence']};
  } catch(e) {
    console.error('Foundation failed at:',stage);
    throw e;
  }
}

async function rehearse() {
  const fixture=await startTestDatabase();let connection,app;
  try {
    assert.match(fixture.uri,/^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+/);
    const name=fixture.databaseName.replace('giu_airbnb_test_','aero_eval_egp_');
    const env={...process.env,...testEnvironment(fixture),NODE_ENV:'development',API_PORT:'4000',DATABASE_NAME:name,AERO_EVALUATION_DATE:DATE,AERO_EVALUATION_GENERATION:'1',FLT27_ENABLED:'false',FLT27_ISOLATED_ACCEPTANCE_ENABLED:'false',GOOGLE_AUTH_ENABLED:'false',BONUS_IDENTITY_ENABLED:'false'};
    const config=readConfig(env);assert.equal(config.stripeSecretKey,null);assert.equal(config.stripeWebhookSecret,null);assert.equal(config.fxRatesApiKey,null);
    assert.equal(config.database.uri,fixture.uri);assert.equal(config.database.name,name);
    connection=await mongoose.createConnection(fixture.uri,{dbName:name,autoIndex:false,autoCreate:false}).asPromise();
    const expected=readEvaluationIdentity(name,env);
    await initializeEvaluationIdentity(connection,expected);await setupCollections(connection);
    await seedReferenceData(connection,resolve('docs/requirements/reference-data.json'));
    await assertFlightModificationIndexesReady(connection);
    app=await createApplication(config,env);await app.listen(0,'127.0.0.1');
    const result=await seedFoundation({app,expected,credentials:foundationCredentials(),origin:config.webOrigin});
    // Repeating the entire first-pass command against populated data must refuse, not duplicate or reset.
    await assert.rejects(seedFoundation({app,expected,credentials:foundationCredentials(),origin:config.webOrigin}),/identity\/reference-only/);
    console.log('PASS: populated target replay refused before writes');
    console.log(JSON.stringify({rehearsal:'disposable-local-only',counts:result.counts,pending:result.pending,externalProviderOperations:0},null,2));
  } finally {if(app)await app.close();if(connection)await connection.close();await fixture.server.stop();}
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  assert.deepEqual(process.argv.slice(2),['--rehearse'],'Only disposable --rehearse execution is enabled');
  await rehearse();
}
