import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { cropSize, safeName, smartCrop } from './imaging.js';
import type { ServerOutput } from './server-output.js';
import type { Device, FillItem, FillResult, Crop } from './protocol.js';

type Source = { folder: string; file: string; device?: Device };
type Review = {
  source: Source;
  digest: string;
  width: number;
  height: number;
  crop: Crop;
};
type Entry = {
  name: string;
  sources: Source[];
  review?: Review;
  download?: { id: string; source: Source; digest: string };
};
type Scan = { device: Device; entries: Entry[]; touched: number };
const digest = (data: Buffer) =>
  createHash('sha256').update(data).digest('hex');
const invalid = (message: string, statusCode = 400): never => {
  throw Object.assign(new Error(message), { statusCode });
};

type Candidate = Review & { scale: number; preview: string };

function prefer(
  source: Source,
  crop: Crop,
  scale: number,
  best: Candidate | undefined,
) {
  if (!best) return true;
  if (scale <= 1 && !source.device) return true;
  if (best.scale <= 1 && !best.source.device) return false;
  if (scale <= 1 && best.scale <= 1)
    return crop.width * crop.height > best.crop.width * best.crop.height;
  if (scale !== best.scale) return scale < best.scale;
  return !source.device && !!best.source.device;
}

async function inventory(output: ServerOutput, devices: Device[]) {
  const groups = new Map<string, Entry>();
  for (const folder of ['', 'originals', ...devices.map((d) => d.id)]) {
    const { names } = await output.inspect(folder, { kind: 'list' });
    for (const file of names!.sort()) {
      let device: Device | undefined;
      let name: string;
      if (folder === 'originals') {
        if (!/\.(jpg|png|webp)$/.test(file)) continue;
        name = file.slice(0, file.lastIndexOf('.'));
      } else {
        if (!file.endsWith('.png')) continue;
        device = devices.find((d) =>
          folder ? folder === d.id : file.endsWith('-' + d.id + '.png'),
        );
        if (!device) continue;
        name = file.slice(0, folder ? -4 : -5 - device.id.length);
      }
      if (safeName(name) !== name) continue;
      const entry = groups.get(name) ?? { name, sources: [] as Source[] };
      entry.sources.push({ folder, file, ...(device ? { device } : {}) });
      groups.set(name, entry);
    }
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function registerFill(
  app: FastifyInstance,
  output: ServerOutput,
  devices: Device[],
  maxPixels: number,
  limit: number,
  ttl: number,
  maxScans: number,
  exclusive: <T>(work: () => Promise<T>) => Promise<T>,
) {
  const scans = new Map<string, Scan>();
  const expire = () => {
    for (const [id, scan] of scans)
      if (Date.now() - scan.touched > ttl) scans.delete(id);
  };
  const timer = setInterval(expire, 30000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    scans.clear();
  });
  const lookup = ({ id, index }: { id: string; index: string }) => {
    expire();
    const scan = scans.get(id);
    const entry = scan?.entries[Number(index)];
    if (!scan || !entry || !/^\d+$/.test(index))
      return invalid('Review expired. Rescan saved wallpapers.', 410);
    scan.touched = Date.now();
    return { device: scan.device, entry };
  };
  const read = async (source: Source) => {
    const { contents } = await output.inspect(source.folder, {
      kind: 'read',
      name: source.file,
      limit,
    });
    return contents!;
  };
  const decode = (data: Buffer) =>
    sharp(data, { limitInputPixels: maxPixels, failOn: 'warning' })
      .autoOrient()
      .toColourspace('srgb');
  async function review(
    entry: Entry,
    device: Device,
    gallery = false,
  ): Promise<FillItem> {
    delete entry.review;
    delete entry.download;
    const { name, sources } = entry;
    const notes: string[] = [];
    const blocked = (reason: string): FillItem => ({
      name,
      group: 'blocked',
      notes: [...notes, reason],
    });
    const targets = sources.filter((s) => s.device === device);
    if (!targets.length && sources.filter((s) => !s.device).length > 1)
      return blocked(
        'Multiple originals share this name. Rename or move duplicates and rescan.',
      );
    let best: Candidate | undefined;
    for (const source of targets.length ? targets : sources) {
      try {
        const data = await read(source);
        const meta = await decode(data).metadata();
        if (
          !['jpeg', 'png', 'webp'].includes(meta.format) ||
          (meta.pages ?? 1) > 1 ||
          (source.device && meta.format !== 'png')
        )
          throw new Error();
        const { width, height } = meta.autoOrient;
        if (
          targets.length &&
          (width !== device.width || height !== device.height)
        )
          throw new Error();
        const preview = await decode(data)
          .resize(720, 720, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 82 })
          .toBuffer();
        const crop = cropSize(width, height, device);
        const scale = Math.max(
          device.width / crop.width,
          device.height / crop.height,
        );
        if (prefer(source, crop, scale, best)) {
          best = {
            source,
            digest: digest(data),
            width,
            height,
            scale,
            crop:
              gallery || targets.length
                ? crop
                : await smartCrop(data, width, height, device),
            preview: 'data:image/webp;base64,' + preview.toString('base64'),
          };
        }
      } catch {
        if (targets.length)
          return blocked(
            'Target exists but is unsafe, unreadable or the wrong size. Move it aside and rescan.',
          );
        notes.push(
          'Skipped ' +
            source.file +
            ' (unreadable, unsafe or outside image limits).',
        );
      }
    }
    if (!best)
      return blocked('No usable image. Restore a supported source and rescan.');
    const { source, width, height, scale, preview, crop } = best;
    if (gallery) {
      if (!targets.length)
        return { name, notes, group: scale > 1 ? 'enlarge' : 'ready' };
      entry.download = { id: randomUUID(), source, digest: best.digest };
    } else if (!targets.length)
      entry.review = { source, width, height, crop, digest: best.digest };
    return {
      name,
      notes,
      ...(entry.download ? { downloadId: entry.download.id } : {}),
      group: targets.length ? 'saved' : scale > 1 ? 'enlarge' : 'ready',
      image: {
        source: source.device?.name ?? 'Original',
        width,
        height,
        scale,
        preview,
        crop,
      },
    };
  }
  app.post<{ Params: { device: string } }>(
    '/api/fill/scan/:device',
    async (req) =>
      exclusive(async () => {
        const device = devices.find((d) => d.id === req.params.device);
        if (!device) return invalid('Choose a catalog device.');
        const entries = await inventory(output, devices).catch(() =>
          invalid(
            'Cannot read the output directory. Check the mount, folders and read permissions, then rescan.',
            503,
          ),
        );
        expire();
        if (scans.size >= maxScans) scans.delete(scans.keys().next().value!);
        const id = randomUUID();
        scans.set(id, { device, entries, touched: Date.now() });
        return { id, count: entries.length };
      }),
  );
  type Params = { id: string; index: string };
  app.post<{ Params: Params }>('/api/fill/:id/:index/review', async (req) =>
    exclusive(async () => {
      const { entry, device } = lookup(req.params);
      return review(entry, device);
    }),
  );
  app.post<{ Params: Params }>('/api/gallery/:id/:index/review', async (req) =>
    exclusive(async () => {
      const { entry, device } = lookup(req.params);
      return review(entry, device, true);
    }),
  );
  app.get<{ Params: Params & { downloadId: string } }>(
    '/api/gallery/:id/:index/:downloadId',
    async (req, reply) =>
      exclusive(async () => {
        const { entry, device } = lookup(req.params);
        const file = entry.download;
        if (
          !file ||
          file.id !== req.params.downloadId ||
          Object.keys(req.query as object).length
        )
          return invalid('Invalid download. Rescan saved wallpapers.', 400);
        const data = await read(file.source).catch(() => undefined);
        if (!data || digest(data) !== file.digest)
          return invalid(
            'The saved PNG changed or is no longer readable. Rescan saved wallpapers.',
            409,
          );
        const name = entry.name + '-' + device.id + '.png';
        return reply
          .header('Cache-Control', 'no-store')
          .header(
            'Content-Disposition',
            `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
          )
          .type('image/png')
          .send(data);
      }),
  );
  app.post<{
    Params: Params;
    Body: { left: number; top: number; folders: boolean };
  }>('/api/fill/:id/:index/save', async (req) =>
    exclusive(async (): Promise<FillResult> => {
      const { entry, device } = lookup(req.params);
      const current = entry.review;
      if (!current) return invalid('Review this wallpaper before saving.', 409);
      const { left, top, folders } = req.body ?? {};
      const { source, width, height, crop } = current;
      if (
        !Number.isInteger(left) ||
        !Number.isInteger(top) ||
        typeof folders !== 'boolean' ||
        left < 0 ||
        top < 0 ||
        left + crop.width > width ||
        top + crop.height > height ||
        Object.keys(req.body).some(
          (k) => !['left', 'top', 'folders'].includes(k),
        )
      )
        return invalid('Invalid framing or layout.');
      const flat = entry.name + '-' + device.id + '.png',
        nested = entry.name + '.png';
      const path = folders ? device.id + '/' + nested : flat;
      const skipped = (message: string): FillResult => ({
        state: 'skipped',
        message,
      });
      try {
        const data = await read(source);
        if (digest(data) !== current.digest)
          return skipped('Source changed. Rescan to review it again.');
        const others = ['jpg', 'png', 'webp']
          .map((ext) => entry.name + '.' + ext)
          .filter(
            (file) => !entry.sources.some((s) => !s.device && s.file === file),
          );
        if (
          (await output.inspect('originals', { kind: 'probe', names: others }))
            .exists
        )
          return skipped('Originals changed. Rescan to review this name.');
        const contents = await decode(data)
          .extract({ ...crop, left, top })
          .resize(device.width, device.height)
          .png()
          .toBuffer();
        if (
          (await output.inspect('', { kind: 'probe', names: [flat] })).exists ||
          (await output.inspect(device.id, { kind: 'probe', names: [nested] }))
            .exists
        )
          return skipped('Target already exists. Rescan.');
        const result = await output.save(req.params.id, [{ path, contents }]);
        if (result.state === 'conflicts')
          return skipped('Target appeared. Rescan.');
        if (result.state === 'failed')
          return { state: 'failed', message: result.failed[0]!.message };
        delete entry.review;
        return { state: 'saved', message: path };
      } catch {
        return {
          state: 'failed',
          message: 'Check source, destination and permissions, then rescan.',
        };
      }
    }),
  );
}
