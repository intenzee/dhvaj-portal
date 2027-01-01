import type { MetadataRoute } from 'next';

/**
 * The portal as an app on a phone's home screen ("Add mobile app"). On iPhone
 * and iPad that is the only way a web app can get push alerts.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'Dhvaj Portal',
    short_name: 'Dhvaj',
    description: 'Your clients, work, time sheet and chat.',
    // As after signing in: each person lands on their own first screen.
    start_url: '/?landing=1',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'My work', url: '/my-work' },
      { name: 'Time sheet', url: '/attendance' },
      { name: 'Chat', url: '/chat' },
    ],
  };
}
