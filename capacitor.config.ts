import type { CapacitorConfig } from '@capacitor/cli';

// Folia Android Capacitor container and WebView runtime configuration.

const config: CapacitorConfig = {
    appId: 'top.izuna.foliamajor.android',
    appName: 'Folia',
    webDir: 'dist',
    loggingBehavior: 'debug',
    backgroundColor: '#09090b',
    server: {
        androidScheme: 'https',
        hostname: 'localhost',
        cleartext: false,
    },
    plugins: {
        SplashScreen: {
            launchAutoHide: true,
            launchShowDuration: 600,
            backgroundColor: '#09090b',
            showSpinner: false,
        },
        StatusBar: {
            overlaysWebView: true,
            style: 'DARK',
            backgroundColor: '#09090b',
        },
    },
};

export default config;
