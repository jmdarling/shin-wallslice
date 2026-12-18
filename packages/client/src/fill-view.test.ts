import { afterEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import './shin-app.js';
import './style.css';
import '@awesome.me/webawesome/dist/styles/webawesome.css';
import devices from '../../server/src/devices.json';
import type { FillGroup } from '../../server/src/protocol.js';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  document.documentElement.classList.remove('wa-dark');
});
const button = (name: string) =>
  page.getByRole('button', { name, exact: true });
const target = '14-inch-macbook-pro-proled-xdr';
function setup(groups: FillGroup[], enabled = true) {
  const saved: unknown[] = [];
  const nativeFetch = globalThis.fetch;
  const requests = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/catalog')
      return Response.json({
        devices,
        serverSavingEnabled: enabled,
        aiEnabled: true,
        preferences: {
          devices: [devices[0]!.id],
          method: 'ai',
          organizeIntoDeviceFolders: true,
        },
      });
    if (!path.startsWith('/api/')) return nativeFetch(path, init);
    if (path === '/api/fill/scan/' + target)
      return Response.json({ id: 'session', count: groups.length });
    const index = Number(path.split('/')[4]);
    if (path.endsWith('/review'))
      return Response.json({
        name: 'Photo ' + index,
        group: groups[index],
        notes: [],
        image: {
          source: 'Generic 4K',
          preview:
            'data:image/svg+xml,' +
            encodeURIComponent(
              '<svg xmlns="http://www.w3.org/2000/svg" width="384" height="216"/>',
            ),
          width: 3840,
          height: 2160,
          crop: { width: 3289, height: 2160, left: 200, top: 0 },
          scale: groups[index] === 'enlarge' ? 1.011 : 0.92,
        },
      });
    if (path.endsWith('/save')) {
      saved.push(JSON.parse(String(init?.body)));
      return Response.json(
        index === 1
          ? { state: 'failed', message: 'Check storage' }
          : { state: 'saved', message: 'Photo.png' },
      );
    }
    throw new Error('Unexpected request ' + path);
  });
  vi.stubGlobal('fetch', requests);
  document.body.append(document.createElement('shin-app'));
  return { saved, requests };
}
async function scan() {
  await button('Fill missing wallpapers').click();
  await page.getByRole('combobox').selectOptions(target);
  await button('Scan saved wallpapers').click();
}
for (const width of [360, 1440]) {
  test(
    'preview, adjust, opt in and recover at ' + width + 'px',
    async () => {
      await page.viewport(width, 800);
      if (width === 360) document.documentElement.classList.add('wa-dark');
      const { requests, saved } = setup(['ready', 'enlarge', 'saved']);
      await scan();
      await expect.element(button('Save 1 to server')).toBeEnabled();
      await button('Clear ready selection').click();
      await expect.element(button('Save 0 to server')).toBeDisabled();
      await button('Select all ready').click();
      await button('Adjust Photo 0').click();
      await page
        .getByRole('button', { name: /Move Photo/ })
        .element()
        .focus();
      await userEvent.keyboard('{ArrowRight}');
      await button('Cancel').click();
      await button('Adjust Photo 0').click();
      await page
        .getByRole('button', { name: /Move Photo/ })
        .element()
        .focus();
      await userEvent.keyboard('{ArrowLeft}');
      await button('Apply framing').click();
      await button('Needs enlargement (1)').click();
      await expect.element(page.getByText('Enlarge by 1.1%')).toBeVisible();
      await page.getByRole('checkbox', { name: 'Photo 1' }).click();
      await button('Already saved (1)').click();
      expect(page.getByRole('checkbox').all()).toHaveLength(0);
      await button('Save 2 to server').click();
      await expect.element(button('Blocked (1)')).toBeVisible();
      expect(saved).toEqual([
        { left: 199, top: 0, folders: true },
        { left: 200, top: 0, folders: true },
      ]);
      expect(document.documentElement.scrollWidth).toBe(width);
      await button('Blocked (1)').click();
      await expect
        .element(page.getByText('Check storage', { exact: true }))
        .toBeVisible();
      await button('Rescan').click();
      await expect.element(button('Save 1 to server')).toBeEnabled();
      await button('Back to Input').click();
      await expect.element(button('Fill missing wallpapers')).toBeVisible();
      expect(
        requests.mock.calls.every(
          ([path]) =>
            !path.startsWith('/api/') ||
            path.startsWith('/api/fill/') ||
            path === '/api/catalog',
        ),
      ).toBe(true);
    },
    15000,
  );
}
test('only offers fill when configured', async () => {
  setup([], false);
  await expect
    .element(page.getByText('Drop or paste your wallpaper here'))
    .toBeVisible();
  expect(button('Fill missing wallpapers').all()).toHaveLength(0);
});
test('opens enlargement when no sharp fit is missing', async () => {
  setup(['saved', 'enlarge']);
  await scan();
  await expect
    .element(page.getByRole('checkbox', { name: 'Photo 1' }))
    .not.toBeChecked();
  await expect.element(button('Save 0 to server')).toBeDisabled();
});
