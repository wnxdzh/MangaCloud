export default {
  appId: 'com.mangacloud.reader',
  appName: '漫境 MangaCloud',
  webDir: 'dist',
  server: {
    androidScheme: 'http',
    iosScheme: 'capacitor',
  },
  ios: {
    contentInset: 'automatic',
    allowsLinkPreview: false,
    scrollEnabled: true,
  },
  android: {
    allowMixedContent: true,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
};
