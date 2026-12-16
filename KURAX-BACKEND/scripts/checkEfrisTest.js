import dotenv from 'dotenv';
import { createEfrisService } from '../services/efrisService.js';

dotenv.config({ path: '../.env' });
dotenv.config({ path: '.env' });

const service = createEfrisService();

try {
  const result = await service.getServerTime();
  console.log(JSON.stringify({
    ok: true,
    environment: 'test',
    serverTime: result.serverTime,
    localTime: result.localTime,
  }, null, 2));
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    environment: 'test',
    code: error.code,
    error: error.message,
  }, null, 2));
  process.exitCode = 1;
}
