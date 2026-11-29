import mysql from 'mysql2/promise';
import { config } from './config.js';

export function createPool() {
  return mysql.createPool({
    ...config.mysql,
    connectionLimit: 10,
    waitForConnections: true,
    // DECIMAL 컬럼을 number로 받는다 (KRW 시세 정밀도에선 문제 없음. 정밀 계산이 필요하면 decimal.js 고려)
    decimalNumbers: true,
  });
}
