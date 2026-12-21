import { afterEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { ShinApp } from './shin-app.js';
import './style.css';
import '@awesome.me/webawesome/dist/styles/webawesome.css';
import devices from '../../server/src/devices.json';
import type { FillGroup } from '../../server/src/protocol.js';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.classList.remove('wa-dark');
});
const button = (name: string) =>
  page.getByRole('button', { name, exact: true });
const target = '14-inch-macbook-pro-proled-xdr';
function setup(groups: FillGroup[], enabled = true, failIndex = -1) {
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
    if (path.endsWith('/file'))
      return new Response('PNG ' + index, {
        headers: { 'Content-Type': 'image/png' },
      });
    if (path.endsWith('/review'))
      return Response.json({
        name: path.startsWith('/api/gallery/')
          ? ['Dusk Ridges', 'Last Light', 'Solar Drift'][index]
          : 'Photo ' + index,
        downloadId: 'file',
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
        index === failIndex
          ? { state: 'failed', message: 'Check storage' }
          : { state: 'saved', message: 'Photo.png' },
      );
    }
    throw new Error('Unexpected request ' + path);
  });
  vi.stubGlobal('fetch', requests);
  const app = new ShinApp();
  document.body.append(app);
  return { app, saved, requests };
}
const radio = (name: string) => page.getByRole('radio', { name, exact: true });
async function scan() {
  await button('More actions').click();
  await page.getByRole('menuitem', { name: 'Fill missing wallpapers' }).click();
  await page.getByRole('combobox').selectOptions(target);
  await button('Scan saved wallpapers').click();
}
for (const width of [360, 1440]) {
  test(
    'preview, adjust, opt in and recover at ' + width + 'px',
    async () => {
      await page.viewport(width, 800);
      if (width === 360) document.documentElement.classList.add('wa-dark');
      const { requests, saved } = setup(['ready', 'enlarge', 'saved'], true, 1);
      await button('More actions').click();
      await expect
        .element(
          page.getByRole('menuitem', { name: 'Fill missing wallpapers' }),
        )
        .toBeVisible();
      await userEvent.keyboard('{Escape}');
      await expect
        .poll(() => button('More actions').element().matches(':focus'))
        .toBe(true);
      await scan();
      await expect.element(button('Save 1 to server')).toBeEnabled();
      await button('Clear ready selection').click();
      await expect.element(button('Save 0 to server')).toBeDisabled();
      await button('Select all ready').click();
      await button('Adjust Photo 0').click();
      await expect.element(radio('Smart (entropy)')).toBeChecked();
      expect(page.getByRole('radio').all()).toHaveLength(6);
      await radio('top left').click();
      await page
        .getByRole('button', { name: /Move Photo/ })
        .element()
        .focus();
      await userEvent.keyboard('{ArrowRight}');
      await button('Cancel').click();
      await button('Adjust Photo 0').click();
      await expect.element(radio('Smart (entropy)')).toBeChecked();
      await radio('bottom right').click();
      const move = page.getByRole('button', { name: /Move Photo/ });
      move.element().focus();
      await userEvent.keyboard('{ArrowLeft}');
      await button('Reset position').click();
      move.element().focus();
      await userEvent.keyboard('{ArrowLeft}');
      await button('Apply framing').click();
      await button('Needs enlargement (1)').click();
      await expect.element(page.getByText('Enlarge by 1.1%')).toBeVisible();
      await button('Adjust Photo 1').click();
      await radio('center').click();
      await radio('Smart (entropy)').click();
      await button('Apply framing').click();
      await expect.element(button('Save 1 to server')).toBeEnabled();
      await page.getByRole('checkbox', { name: 'Photo 1' }).click();
      await button('Ready (1)').click();
      await button('Adjust Photo 0').click();
      await expect.element(radio('bottom right')).toBeChecked();
      await radio('center').click();
      await userEvent.keyboard('{Escape}');
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      await button('Already saved (1)').click();
      expect(page.getByRole('checkbox').all()).toHaveLength(0);
      await button('Save 2 to server').click();
      await expect.element(button('Blocked (1)')).toBeVisible();
      expect(saved).toEqual([
        { left: 550, top: 0, folders: true },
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
      await expect.element(button('More actions')).toBeVisible();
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
test('the keyboard menu respects upload activity and preserves Input preferences', async () => {
  const { app } = setup([]);
  const trigger = button('More actions');
  await expect.element(trigger).toBeEnabled();
  const before = structuredClone(app.prefs);
  app.busy = 'Uploading';
  await expect.element(trigger).toBeDisabled();
  app.busy = '';
  await expect.element(trigger).toBeEnabled();
  trigger.element().focus();
  await userEvent.keyboard('{Enter}');
  await expect
    .poll(() =>
      page
        .getByRole('menuitem', { name: 'Fill missing wallpapers' })
        .element()
        .matches(':focus-within'),
    )
    .toBe(true);
  await userEvent.keyboard('{Enter}');
  await page.getByRole('combobox').selectOptions(target);
  await button('Back to Input').click();
  expect(app.prefs).toEqual(before);
});
test('only offers fill when configured', async () => {
  setup([], false);
  await expect
    .element(page.getByText('Drop or paste your wallpaper here'))
    .toBeVisible();
  expect(button('More actions').all()).toHaveLength(0);
});
test('opens enlargement when no sharp fit is missing', async () => {
  setup(['saved', 'enlarge']);
  await scan();
  await expect
    .element(page.getByRole('checkbox', { name: 'Photo 1' }))
    .not.toBeChecked();
  await expect.element(button('Save 0 to server')).toBeDisabled();
});

for (const width of [360, 1440])
  for (const dark of [false, true]) {
    test(`Gallery at ${width}px, dark=${dark}`, async () => {
      await page.viewport(width, 800);
      document.documentElement.classList.toggle('wa-dark', dark);
      const groups: FillGroup[] = ['saved', 'ready', 'saved'];
      const { app, saved, requests } = setup(groups);
      const downloads: string[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
        function (this: HTMLAnchorElement) {
          downloads.push(this.download);
        },
      );
      await button('More actions').click();
      const prefs = structuredClone(app.prefs);
      await page.getByRole('menuitem', { name: 'Gallery' }).click();
      await page.getByRole('combobox').selectOptions(target);
      await button('Scan saved wallpapers').click();
      await expect
        .element(page.getByText('2 saved · 1 missing this size'))
        .toBeVisible();
      expect(page.getByRole('article').all()).toHaveLength(2);
      const first = button('Download PNG for Dusk Ridges');
      first.element().focus();
      await userEvent.keyboard('{Enter}');
      await expect.poll(() => downloads.length).toBe(1);
      await button('Download PNG for Solar Drift').click();
      await expect
        .poll(() => downloads)
        .toEqual([
          'Dusk Ridges-' + target + '.png',
          'Solar Drift-' + target + '.png',
        ]);
      requests.mockResolvedValueOnce(
        Response.json({ message: 'PNG changed. Rescan.' }, { status: 409 }),
      );
      await first.click();
      await expect
        .element(page.getByText('PNG changed. Rescan.', { exact: true }))
        .toBeVisible();
      expect(downloads).toHaveLength(2);
      await button('Fill missing wallpapers').click();
      await expect.element(button('Save 1 to server')).toBeEnabled();
      expect(saved).toEqual([]);
      await button('Save 1 to server').click();
      await expect.poll(() => saved.length).toBe(1);
      groups[1] = 'saved';
      await button('Back to Gallery').click();
      await expect.element(button('Download PNG for Last Light')).toBeVisible();
      expect(page.getByRole('article').all()).toHaveLength(3);
      expect(
        app
          .shadowRoot!.querySelector('fill-view')!
          .shadowRoot!.querySelector('main')!.scrollWidth,
      ).toBeLessThanOrEqual(width);
      await button('Change device').click();
      expect(page.getByRole('article').all()).toHaveLength(0);
      await button('Back to Input').click();
      expect(app.prefs).toEqual(prefs);
    }, 15000);
  }

test('Gallery separates empty, missing, blocked and inaccessible results', async () => {
  const groups: FillGroup[] = [];
  const { requests } = setup(groups);
  await button('More actions').click();
  await page.getByRole('menuitem', { name: 'Gallery' }).click();
  await page.getByRole('combobox').selectOptions(target);
  await button('Scan saved wallpapers').click();
  await expect
    .element(page.getByText('No matching files.', { exact: false }))
    .toBeVisible();
  groups.push('enlarge', 'blocked');
  await button('Rescan').click();
  await expect
    .element(
      page.getByText('No wallpapers saved for this device', { exact: false }),
    )
    .toBeVisible();
  await expect.element(button('Fill missing wallpapers')).toBeEnabled();
  await page.getByText('Blocked (1)').click();
  await expect
    .element(page.getByText('Last Light', { exact: false }))
    .toBeVisible();
  requests.mockResolvedValueOnce(
    Response.json(
      { message: 'Cannot read the output directory.' },
      { status: 503 },
    ),
  );
  await button('Rescan').click();
  await expect
    .element(
      page.getByText('Cannot read the output directory.', { exact: true }),
    )
    .toBeVisible();
  await expect.element(button('Rescan')).toBeEnabled();
});
