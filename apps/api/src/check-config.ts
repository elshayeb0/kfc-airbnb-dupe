import { existsSync } from 'node:fs';
import { readConfig } from './platform/config';
if (existsSync('.env')) process.loadEnvFile('.env');
const config = readConfig(process.env);
console.log(JSON.stringify({ status: 'valid', environment: config.environment, databaseEnabled: config.database !== null, databaseName: config.database?.name ?? null }));
