import {
  mkdtemp,
  mkdir,
  rm,
  writeFile,
  readFile,
  link,
  symlink,
  readdir,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, expect, test, vi } from 'vitest';
import defaults from '../../../config/default.json' with { type: 'json' };
import { buildApp } from './app.js';
import type { FillItem, FillScan, FillResult } from './protocol.js';
import { ServerOutput } from './server-output.js';

const target = '14-inch-macbook-pro-proled-xdr',
  old = '14-inch-nov-2024-macbook-pro',
  four = 'generic-16x9-4k';
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of cleanup.reverse()) await f();
  cleanup.length = 0;
});
const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#123456' } })
    .png()
    .toBuffer();
async function fixture(enabled = true, ai = false) {
  const root = await mkdtemp(join(tmpdir(), 'fill-'));
  const output = join(root, 'output');
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const app = buildApp({
    ...defaults,
    logLevel: 'silent',
    ...(ai
      ? {
          ai: {
            enabled: true,
            model: 'test',
            baseUrl: 'http://127.0.0.1:1234',
            token: 'test',
          },
        }
      : {}),
    dataDirectory: join(root, 'data'),
    temporaryDirectory: join(root, 'tmp'),
    ...(enabled ? { outputDirectory: output } : {}),
  });
  cleanup.push(() => app.close());
  await app.ready();
  const post = (path: string, payload?: object) =>
    app.inject({
      method: 'POST',
      url: '/api/fill/' + path,
      ...(payload ? { payload } : {}),
    });
  const scan = async () => {
    const response = await post('scan/' + target);
    expect(response.statusCode, response.body).toBe(200);
    const { id, count } = response.json<FillScan>();
    const items: FillItem[] = [];
    for (let i = 0; i < count; i++) {
      const r = await post(id + '/' + i + '/review');
      expect(r.statusCode).toBe(200);
      items.push(r.json<FillItem>());
    }
    const save = async (index: number, folders = true) => {
      const { left, top } = items[index]!.image!.crop;
      const r = await post(id + '/' + index + '/save', { left, top, folders });
      expect(r.statusCode, r.body).toBe(200);
      return r.json<FillResult>();
    };
    return { id, items, save };
  };
  const put = async (path: string, bytes: Buffer | string) => {
    const filename = join(output, path);
    await mkdir(join(filename, '..'), { recursive: true });
    await writeFile(filename, bytes);
  };
  return { app, post, scan, output, put };
}

test('mixed layouts, orientation, original precedence, exact output, no replacement and repeat scan', async () => {
  const { put, scan, output, post } = await fixture();
  const original = await sharp(await png(2100, 3200))
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const large = await png(3840, 2160),
    existing = await png(3024, 1986);
  const files: Record<string, Buffer> = {
    'originals/A.1-dusk.jpg': original,
    ['A.1-dusk-' + four + '.png']: large,
    [four + '/B.png']: large,
    ['C-' + old + '.png']: await png(3024, 1964),
    ['D-' + target + '.png']: existing,
    'junk.png': existing,
  };
  for (const [path, bytes] of Object.entries(files)) await put(path, bytes);
  const { id, items, save } = await scan();
  expect(items.map((i) => i.group)).toEqual([
    'ready',
    'ready',
    'enlarge',
    'saved',
  ]);
  expect(items[0]).toMatchObject({
    name: 'A.1-dusk',
    image: { source: 'Original', width: 3200, height: 2100 },
  });
  expect(items[2]!.image!.scale).toBeCloseTo(1.011, 3);
  expect(await readdir(output)).not.toContain(target);
  expect(
    (await post(id + '/0/save', { left: -1, top: 0, folders: false }))
      .statusCode,
  ).toBe(400);
  expect(
    (await post(id + '/3/save', { left: 0, top: 0, folders: false }))
      .statusCode,
  ).toBe(409);
  for (const index of [0, 1]) {
    const result = await save(index);
    expect(result.state, result.message).toBe('saved');
    const { info } = await sharp(join(output, result.message))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([3024, 1986]);
  }
  for (const [path, bytes] of Object.entries(files))
    expect((await readFile(join(output, path))).equals(bytes)).toBe(true);
  expect((await scan()).items.map((i) => i.group)).toEqual([
    'saved',
    'saved',
    'enlarge',
    'saved',
  ]);
}, 30000);

test('blocks unsafe files, corrupt targets and ambiguous originals, falls back to a readable crop', async () => {
  const { put, output, scan } = await fixture();
  const data = await png(80, 40);
  await put('originals/A.jpg', 'bad');
  await put('originals/A.png', data);
  await put('originals/B.png', 'bad');
  await put('B-' + four + '.png', data);
  await put(target + '/C.png', data);
  await put('originals/D.png', data);
  await link(join(output, 'originals/D.png'), join(output, 'originals/E.png'));
  await symlink(join(output, 'junk'), join(output, 'originals/F.png'));
  const { items } = await scan();
  expect(items.map((i) => i.group)).toEqual([
    'blocked',
    'enlarge',
    'blocked',
    'blocked',
    'blocked',
    'blocked',
  ]);
  expect(items[0]!.notes.join()).toContain('Multiple');
  expect(items[1]!.notes.join()).toContain('Skipped');
}, 15000);

test('changes after review, both destination layouts and retry after a failed write', async () => {
  const { put, output, scan } = await fixture();
  const data = await png(100, 100);
  for (const n of ['A', 'B', 'C']) await put('originals/' + n + '.png', data);
  const { save } = await scan();
  await put('originals/A.png', await png(90, 90));
  expect((await save(0)).state).toBe('skipped');
  await put(target + '/B.png', 'occupied');
  expect((await save(1, false)).state).toBe('skipped');
  expect(await readFile(join(output, target, 'B.png'), 'utf8')).toBe(
    'occupied',
  );
  vi.spyOn(ServerOutput.prototype, 'save').mockRejectedValueOnce(
    new Error('full'),
  );
  expect((await save(2)).state).toBe('failed');
  const retry = await scan();
  expect((await retry.save(2, false)).state).toBe('saved');
  expect((await retry.save(0)).state).toBe('saved');
  expect((await scan()).items.map((i) => i.group)).toEqual([
    'saved',
    'blocked',
    'saved',
  ]);
}, 30000);

test('requires configuration and a readable root, distinguishes empty, refuses linked folders', async () => {
  expect((await (await fixture(false)).post('scan/' + target)).statusCode).toBe(
    404,
  );
  const { post, output, scan } = await fixture();
  expect((await post('scan/' + target)).statusCode).toBe(503);
  await mkdir(output);
  expect((await scan()).items).toHaveLength(0);
  await symlink(tmpdir(), join(output, 'originals'));
  expect((await post('scan/' + target)).statusCode).toBe(503);
  expect((await post('scan/unknown')).statusCode).toBe(400);
});

test('serializes concurrent creates and saves the chosen edge without AI or OLEDify', async () => {
  const { put, scan, post, output } = await fixture(true, true);
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected provider call'));
  const left = await sharp({
    create: { width: 200, height: 100, channels: 3, background: '#0a0a0a' },
  })
    .png()
    .toBuffer();
  const source = await sharp({
    create: { width: 400, height: 100, channels: 3, background: '#f0f0f0' },
  })
    .composite([{ input: left, top: 0, left: 0 }])
    .png()
    .toBuffer();
  await put('originals/Test.png', source);
  const { id } = await scan();
  const results = await Promise.all(
    [true, false].map((folders) =>
      post(id + '/0/save', { folders, top: 0, left: 0 }),
    ),
  );
  expect(
    results.filter(
      (r) => r.statusCode === 200 && r.json<FillResult>().state === 'saved',
    ),
  ).toHaveLength(1);
  const path = results
    .find((r) => r.statusCode === 200)!
    .json<FillResult>().message;
  const [pixel] = await sharp(join(output, path))
    .extract({ left: 100, top: 100, width: 1, height: 1 })
    .raw()
    .toBuffer();
  expect(pixel).toBe(10);
  expect(fetch).not.toHaveBeenCalled();
}, 15000);

test('Gallery serves only the reviewed device PNG and rescans after Fill', async () => {
  const { app, post, put, scan, output } = await fixture(true, true);
  const dusk = await png(3024, 1986);
  const solar = await sharp(dusk).negate().png().toBuffer();
  const flat = 'Dusk Ridges-' + target + '.png';
  const nested = target + '/Solar Drift.png';
  await put(flat, dusk);
  await put(nested, solar);
  await put('originals/Last Light.png', await png(3840, 2160));
  const gallery = async () => {
    const { id, count } = (await post('scan/' + target)).json<FillScan>();
    const rows: FillItem[] = [];
    for (let i = 0; i < count; i++) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/gallery/${id}/${i}/review`,
      });
      expect(response.statusCode).toBe(200);
      rows.push(response.json<FillItem>());
    }
    return {
      rows,
      id,
      url: (i: number) => `/api/gallery/${id}/${i}/${rows[i]!.downloadId}`,
    };
  };
  const { rows, url, id } = await gallery();
  expect(rows.map((r) => [r.name, r.group])).toEqual([
    ['Dusk Ridges', 'saved'],
    ['Last Light', 'ready'],
    ['Solar Drift', 'saved'],
  ]);
  expect(rows[1]?.image).toBeUndefined();
  expect((await app.inject(url(1))).statusCode).toBe(400);
  expect(
    (await post(id + '/1/save', { left: 0, top: 0, folders: true })).statusCode,
  ).toBe(409);
  for (const [i, bytes] of [
    [0, dusk],
    [2, solar],
  ] as const) {
    const response = await app.inject(url(i));
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['content-disposition']).toBe(
      "attachment; filename*=UTF-8''" +
        encodeURIComponent(rows[i]!.name + '-' + target + '.png'),
    );
    expect(response.rawPayload.equals(bytes)).toBe(true);
  }
  expect(
    (await app.inject(url(0) + '?path=originals/Last.png')).statusCode,
  ).toBe(400);
  await put(target + '/Dusk Ridges.png', solar);
  const duplicate = await gallery();
  expect(duplicate.rows).toHaveLength(3);
  expect((await app.inject(duplicate.url(0))).rawPayload.equals(dusk)).toBe(
    true,
  );
  await put(flat, solar);
  const stale = await app.inject(url(0));
  expect(stale.statusCode).toBe(409);
  expect(stale.json().message).toMatch(/Rescan/);
  await rm(join(output, flat));
  expect((await app.inject(url(0))).statusCode).toBe(409);
  await symlink(join(output, nested), join(output, flat));
  expect((await app.inject(url(0))).statusCode).toBe(409);
  expect((await gallery()).rows[0]?.group).toBe('blocked');
  await rm(join(output, flat));
  expect((await (await scan()).save(1)).state).toBe('saved');
  expect((await gallery()).rows.map((r) => r.group)).toEqual([
    'saved',
    'saved',
    'saved',
  ]);
}, 20000);

test('Gallery routes require server output', async () => {
  const { app } = await fixture(false);
  expect((await app.inject('/api/gallery/session/0/file')).statusCode).toBe(
    404,
  );
  expect(
    (await app.inject({ method: 'POST', url: '/api/gallery/session/0/review' }))
      .statusCode,
  ).toBe(404);
});
