import type { CapacitorConfig } from '@capacitor/cli';

const localQa = process.env.LUMINEX_MOBILE_QA === 'true';

if (localQa && process.env.VITE_API_BASE_URL !== 'http://localhost:15080/api') {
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
