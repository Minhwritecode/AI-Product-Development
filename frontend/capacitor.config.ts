import type { CapacitorConfig } from '@capacitor/cli';

const localQa = process.env.LUMINEX_MOBILE_QA === 'true';

if (localQa && !['http://localhost:15080/api', 'http://127.0.0.1:15080/api'].includes(process.env.VITE_API_BASE_URL ?? '')) {
  throw new Error('Mobile QA requires the loopback fixture API');
}

const config: CapacitorConfig = {
  appId: 'vn.luminex.operations',
  appName: 'Luminex',
  webDir: 'dist',
  ios: { scheme: 'Luminex' }
};

if (localQa) config.server = { androidScheme: 'http' };

export default config;
