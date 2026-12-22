import {
  mkdtemp,
  mkdir,
  rm,
  readFile,
  readdir,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { expect, test, vi } from 'vitest';
import defaults from '../../../config/default.json' with { type: 'json' };
import { buildApp } from './app.js';
import type { Job, Manifest, FillScan, FillItem } from './protocol.js';

vi.mock('./devices.json', () => ({
  default: [
    { id: 'wide', name: 'Wide', width: 16385, height: 4096 },
    { id: 'small', name: 'Small', width: 640, height: 360 },
  ],
}));

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'large-wallpaper-'));
  const outputDirectory = join(root, 'output');
  const temporaryDirectory = join(root, 'jobs');
  await mkdir(outputDirectory);
  const app = buildApp({
    ...defaults,
    logLevel: 'silent',
    maxJobs: 1,
    temporaryDirectory,
    outputDirectory,
    dataDirectory: join(root, 'data'),
  });
  await app.ready();
  const upload = (payload: Buffer) =>
    app.inject({
      method: 'POST',
      url: '/api/jobs',
      headers: { 'content-type': 'application/octet-stream' },
      payload,
    });
  const post = (url: string, payload?: object) =>
    app.inject({ method: 'POST', url, ...(payload ? { payload } : {}) });
  return {
    app,
    upload,
    post,
    outputDirectory,
    temporaryDirectory,
    async [Symbol.asyncDispose]() {
      await app.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('large rotated source, wide preset, lossless originals, Gallery and Fill', async () => {
  await using f = await fixture();
  const { app, upload, post, outputDirectory } = f;
  expect((await app.inject('/api/catalog')).json()).not.toHaveProperty(
    'limits',
  );
  const bytes = await sharp({
    create: { width: 4096, height: 16386, channels: 3, background: '#101010' },
  })
    .withMetadata({ orientation: 6 })
    .png()
    .toBuffer();
  const result = await upload(bytes);
  expect(result.statusCode, result.body).toBe(200);
  const job = result.json<Job>();
  expect([job.width, job.height]).toEqual([16386, 4096]);
  const base = '/api/jobs/' + job.id;
  const render = await post(base + '/render', {
    crops: { wide: { left: 1, top: 0, width: 16385, height: 4096 } },
    oled: true,
    threshold: 16,
  });
  expect(render.statusCode, render.body).toBe(200);
  const m = render.json<Manifest>();
  expect((await app.inject(m.source)).statusCode).toBe(200);
  const png = (await app.inject(m.outputs.wide!)).rawPayload;
  expect(await sharp(png).metadata()).toMatchObject({
    width: 16385,
    height: 4096,
    format: 'png',
  });
  expect([
    ...(await sharp(png)
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .raw()
      .toBuffer()),
  ]).toEqual([0, 0, 0, 255]);
  const zip = new ZipReader(
    new Uint8ArrayReader(
      (await app.inject(base + '/zip/' + m.revision + '?name=Wide')).rawPayload,
    ),
  );
  for (const entry of await zip.getEntries()) {
    if (!entry.directory)
      expect(
        Buffer.from(await entry.getData(new Uint8ArrayWriter())).equals(
          entry.filename.startsWith('originals/') ? bytes : png,
        ),
      ).toBe(true);
  }
  await zip.close();
  const save = await post(base + '/save/' + m.revision, {
    name: 'Wide',
    organizeIntoDeviceFolders: false,
  });
  expect(save.statusCode, save.body).toBe(200);
  expect(
    (await readFile(join(outputDirectory, 'originals/Wide.png'))).equals(bytes),
  ).toBe(true);
  await mkdir(join(outputDirectory, 'wide'));
  await writeFile(join(outputDirectory, 'wide/Copy.png'), png);
  const gallery = (await post('/api/fill/scan/wide')).json<FillScan>();
  expect(gallery.count).toBe(2);
  for (const index of [0, 1]) {
    const path = '/api/gallery/' + gallery.id + '/' + index;
    const item = (await post(path + '/review')).json<FillItem>();
    expect(item.group).toBe('saved');
    expect(
      (await app.inject(path + '/' + item.downloadId)).rawPayload.equals(png),
    ).toBe(true);
  }
  const scan = (await post('/api/fill/scan/small')).json<FillScan>();
  expect(scan.count).toBe(2);
  for (const index of [0, 1]) {
    const path = '/api/fill/' + scan.id + '/' + index;
    const item = (await post(path + '/review')).json<FillItem>();
    expect(item.group).toBe('ready');
    expect(item.image?.preview).toMatch(/^data:image/);
    const { left, top } = item.image!.crop;
    expect(
      (await post(path + '/save', { left, top, folders: index === 0 })).json()
        .state,
    ).toBe('saved');
  }
}, 60000);

test('a full scratch disk releases the job and leaves saved files untouched', async () => {
  await using f = await fixture();
  const saved = join(f.outputDirectory, 'Existing-small.png');
  const data = await sharp({
    create: { width: 32, height: 32, channels: 3, background: 'red' },
  })
    .png()
    .toBuffer();
  await writeFile(saved, data);
  using failure = vi
    .spyOn(sharp.prototype, 'toFile')
    .mockRejectedValueOnce(
      Object.assign(new Error('disk full'), { code: 'ENOSPC' }),
    );
  const result = await f.upload(data);
  expect(failure).toHaveBeenCalledOnce();
  expect(result.statusCode).toBe(503);
  expect(result.json().message).toMatch(/disk space/);
  const [processDir] = await readdir(f.temporaryDirectory);
  expect(await readdir(join(f.temporaryDirectory, processDir!))).toEqual([]);
  expect((await readFile(saved)).equals(data)).toBe(true);
  expect((await f.upload(data)).statusCode).toBe(200);
});
