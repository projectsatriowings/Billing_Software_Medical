import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.atriowings.billing',
  appName: 'Atriowings Billing Software',
  webDir: 'client/dist',
  server: {
    url: process.env.CAPACITOR_SERVER_URL || 'https://pbs.atriowings.in',
    cleartext: true,
    androidScheme: 'https',
  },
  android: {
    allowMixedContent: true,
    captureInput: true,
    webContentsDebuggingEnabled: true,
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'disable',
      style: 'DARK',
    },
    StatusBar: {
      overlaysWebView: true,
      style: 'DARK',
      backgroundColor: '#0F2D2E',
    },
    SplashScreen: {
      launchShowDuration: 2000,
      backgroundColor: '#0F2D2E',
      showSpinner: false,
    },
  },
};

export default config;
