import { pino, transport } from 'pino';
import path from 'node:path';
import { config } from './config';

export const log = config.logDir
  ? pino({ level: 'info' }, transport({ target: 'pino-roll', // section 26: keep 180 days of logs
      options: { file: path.join(config.logDir, 'app'), frequency: 'daily', mkdir: true, extension: '.log', limit: { count: 185 } } }))
  : pino({ level: config.env === 'test' ? 'silent' : 'info' });
