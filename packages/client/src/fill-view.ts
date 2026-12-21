import { downloadFile } from './download.js';
import {
  anchoredCrop,
  cropMethods,
  cropMethodStyles,
  type LocalMethod,
} from './crop-method.js';
import { LitElement, html, css, nothing } from 'lit';
import { ActivityDock, activityStyles } from './activity-dock.js';
import type {
  Device,
  Crop,
  FillGroup,
  FillItem,
  FillScan,
  FillResult,
} from '../../server/src/protocol.js';
import './crop-editor.js';
import '@awesome.me/webawesome/dist/components/button/button.js';
import '@awesome.me/webawesome/dist/components/spinner/spinner.js';

type Framing = { method: LocalMethod; crop: Crop };
type Row = FillItem & { framing?: Framing; index: number; selected: boolean };
const labels = {
  ready: 'Ready',
  enlarge: 'Needs enlargement',
  saved: 'Already saved',
  blocked: 'Blocked',
};
const groups = Object.keys(labels) as FillGroup[];

async function post<T>(path: string, body?: object): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: 'POST',
    ...(body
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok)
    throw new Error(((await response.json()) as { message: string }).message);
  return response.json() as Promise<T>;
}

export class FillView extends LitElement {
  static properties = {
    devices: { attribute: false },
    fromGallery: { attribute: false },
    filling: { state: true },
    folders: { attribute: false },
    target: { state: true },
    group: { state: true },
    busy: { state: true },
    rows: { state: true },
    editing: { state: true },
  };
  devices: Device[] = [];
  folders = false;
  fromGallery = false;
  private filling = false;
  private get gallery() {
    return this.fromGallery && !this.filling;
  }
  private switchView() {
    this.filling = !this.filling;
    this.rows = undefined;
    this.dock.reset();
    if (this.device) void this.scan();
  }
  private target = '';
  private group: FillGroup = 'ready';
  private busy = '';
  private rows: Row[] | undefined;
  private scanId = '';
  private editing: undefined | ({ row: Row } & Framing);
  private dock = new ActivityDock(this);
  private get device() {
    return this.devices.find((d) => d.id === this.target);
  }
  private get selected() {
    return this.rows?.filter((row) => row.selected) ?? [];
  }
  private openGroup() {
    this.group =
      groups.find((g) => this.rows?.some((row) => row.group === g)) ?? 'ready';
    this.shadowRoot!.querySelector('main')!.scrollTop = 0;
  }
  private async scan() {
    if (this.busy || !this.device) return;
    this.rows = undefined;
    this.busy = 'Scanning saved wallpapers';
    this.dock.reset();
    const activity = { id: 'scan', label: this.busy };
    this.dock.set({ ...activity, state: 'working' });
    try {
      const { id, count } = await post<FillScan>('fill/scan/' + this.device.id);
      this.scanId = id;
      const rows: Row[] = [];
      for (let index = 0; index < count; index++) {
        if (!this.isConnected) return;
        const item = await post<FillItem>(
          (this.gallery ? 'gallery/' : 'fill/') + id + '/' + index + '/review',
        );
        rows.push({ ...item, index, selected: item.group === 'ready' });
        this.busy = 'Reviewed ' + rows.length + ' of ' + count;
        this.dock.set({ ...activity, state: 'working', detail: this.busy });
      }
      this.rows = rows;
      this.openGroup();
      const warnings = rows.filter((r) => r.notes.length);
      this.dock.set({
        ...activity,
        state: warnings.length ? 'attention' : 'completed',
        detail: count + ' names reviewed. ' + warnings.length + ' with issues.',
        details: html`${warnings.map((r) => html`<p>${r.name} — ${r.notes.join(' ')}</p>`)}`,
      });
    } catch (error) {
      if (this.gallery) this.dock.expanded = true;
      this.dock.set({
        ...activity,
        state: 'failed',
        detail: (error as Error).message,
        action: { label: 'Rescan', run: () => this.scan() },
      });
    } finally {
      this.busy = '';
    }
  }
  private async save() {
    const picked = this.selected,
      device = this.device;
    if (this.busy || !picked.length || !device) return;
    const activity = { id: 'save', label: 'Saving wallpapers' };
    const results: (FillResult & { name: string })[] = [];
    this.dock.remove('save');
    this.busy = 'Saving wallpapers';
    try {
      for (const row of picked) {
        if (!this.isConnected) return;
        this.busy = 'Saving ' + (results.length + 1) + ' of ' + picked.length;
        this.dock.set({
          ...activity,
          state: 'working',
          detail: this.busy + ' · ' + row.name,
        });
        const image = row.image!;
        const { left, top } = row.framing?.crop ?? image.crop;
        let result: FillResult;
        try {
          result = await post<FillResult>(
            'fill/' + this.scanId + '/' + row.index + '/save',
            { left, top, folders: this.folders },
          );
        } catch (error) {
          result = {
            state: 'failed',
            message:
              (error as Error).message +
              ' Rescan to check which files were saved.',
          };
        }
        results.push({ ...result, name: row.name });
        row.selected = false;
        if (result.state === 'saved') {
          row.group = 'saved';
          row.notes = [];
        } else {
          row.group = 'blocked';
          row.notes = [result.message];
        }
      }
      const saved = results.filter((r) => r.state === 'saved').length,
        failed = results.filter((r) => r.state === 'failed').length;
      this.dock.set({
        ...activity,
        state: failed
          ? 'failed'
          : saved === picked.length
            ? 'completed'
            : 'attention',
        detail:
          saved +
          ' saved, ' +
          (picked.length - saved - failed) +
          ' skipped, ' +
          failed +
          ' failed.',
        details: html`${results.map((r) => html`<p>${r.name} · ${r.state} — ${r.message}</p>`)}`,
        action:
          saved === picked.length
            ? undefined
            : { label: 'Rescan', run: () => this.scan() },
      });
      this.openGroup();
    } finally {
      this.busy = '';
    }
  }
  private async edit(row: Row) {
    this.editing = {
      row,
      method: row.framing?.method ?? 'entropy',
      crop: row.framing?.crop ?? row.image!.crop,
    };
    await this.updateComplete;
    this.shadowRoot!.querySelector('dialog')!.showModal();
  }
  private resetPosition(method: LocalMethod) {
    const { row } = this.editing!;
    const { crop, width, height } = row.image!;
    this.editing = {
      row,
      method,
      crop:
        method === 'entropy' ? crop : anchoredCrop(crop, width, height, method),
    };
  }
  private editor() {
    if (!this.editing) return nothing;
    const { row, crop, method } = this.editing,
      image = row.image!;
    return html`<dialog
      aria-labelledby="edit-title"
      @close=${() => {
        this.editing = undefined;
      }}
    >
      <h2 id="edit-title">${row.name}</h2>
      <p>${image.source} · ${image.width} × ${image.height} px</p>
      <div class="framing">
        <div>
          <crop-editor
            style=${'max-width:' + (55 * image.width) / image.height + 'dvh'}
            .source=${image.preview}
            .imageWidth=${image.width}
            .imageHeight=${image.height}
            .crop=${crop}
            .label=${row.name}
            @crop-change=${(e: CustomEvent<Crop>) => {
              this.editing!.crop = e.detail;
            }}
          ></crop-editor>
          <p>Drag or use arrow keys. Hold Shift to move 10 pixels.</p>
        </div>
        <div class="controls" role="group" aria-label="Crop method">
          ${cropMethods(method, (choice) => {
            if (choice !== 'ai') this.resetPosition(choice);
          })}
          <wa-button
            size="s"
            appearance="outlined"
            @click=${() => this.resetPosition(method)}
            >Reset position</wa-button
          >
        </div>
      </div>
      <div class="row">
        <wa-button
          appearance="outlined"
          @click=${() => this.shadowRoot!.querySelector('dialog')!.close()}
          >Cancel</wa-button
        >
        <wa-button
          variant="brand"
          @click=${() => {
            row.framing = { method, crop: this.editing!.crop };
            this.shadowRoot!.querySelector('dialog')!.close();
            this.requestUpdate();
          }}
          >Apply framing</wa-button
        >
      </div>
    </dialog>`;
  }
  private card(row: Row) {
    const image = row.image,
      device = this.device!,
      editable = row.group === 'ready' || row.group === 'enlarge';
    let preview: ReturnType<typeof html> | typeof nothing = nothing;
    if (image) {
      const { width, height } = image;
      const crop = row.framing?.crop ?? image.crop;
      const x = (crop.left / (width - crop.width || 1)) * 100,
        y = (crop.top / (height - crop.height || 1)) * 100;
      const img = html`<img
        loading="lazy"
        style=${'aspect-ratio:' + device.width + '/' + device.height + ';object-position:' + x + '% ' + y + '%'}
        alt=${row.name}
        src=${image.preview}
      />`;
      preview = editable
        ? html`<button
            class="picture"
            ?disabled=${!!this.busy}
            aria-label=${'Adjust ' + row.name}
            @click=${() => this.edit(row)}
          >
            ${img}
          </button>`
        : img;
    }
    if (this.gallery)
      return html`<article>
        ${preview}
        <div class="caption row">
          <span>${row.name}</span>
          <wa-button
            appearance="outlined"
            variant="brand"
            ?disabled=${!!this.busy}
            @click=${() => this.download(row)}
            >Download PNG<span class="sr-only">
              for ${row.name}</span
            ></wa-button
          >
        </div>
      </article>`;
    return html`<article>
      ${preview}
      <label
        >${
          editable
            ? html`<input
                type="checkbox"
                ?disabled=${!!this.busy}
                .checked=${row.selected}
                @change=${(e: Event) => {
                  row.selected = (e.target as HTMLInputElement).checked;
                  this.requestUpdate();
                }}
              />`
            : nothing
        }${row.name}</label
      >
      ${
        image
          ? html`<small
                >${row.group === 'saved' ? device.name : image.source} ·
                ${row.group === 'saved' ? device.width : image.width} ×
                ${row.group === 'saved' ? device.height : image.height}</small
              >
              ${row.group === 'enlarge' ? html`<strong>Enlarge by ${Math.max(0.1, Math.round((image.scale - 1) * 1000) / 10)}%</strong>` : nothing}`
          : nothing
      }
      ${row.notes.map((n) => html`<p>${n}</p>`)}
    </article>`;
  }
  private async download(row: Row) {
    if (this.busy || !this.device || !row.downloadId) return;
    this.busy = 'Preparing download';
    const filename = row.name + '-' + this.device.id + '.png';
    const activity = { id: 'download', label: filename };
    this.dock.set({ ...activity, state: 'working' });
    try {
      await downloadFile(
        `/api/gallery/${this.scanId}/${row.index}/${row.downloadId}`,
        filename,
        true,
      );
      this.dock.set({
        ...activity,
        state: 'completed',
        detail: 'Download handed to browser',
      });
    } catch (error) {
      this.dock.set({
        ...activity,
        state: 'failed',
        detail: (error as Error).message,
        action: { label: 'Rescan', run: () => this.scan() },
      });
      this.dock.expanded = true;
    } finally {
      this.busy = '';
    }
  }
  private galleryGrid(rows: Row[]) {
    const saved = rows.filter((r) => r.group === 'saved');
    const blocked = rows.filter((r) => r.group === 'blocked');
    const gaps = rows.filter(
      (r) => r.group === 'ready' || r.group === 'enlarge',
    ).length;
    return html` <div class="row summary">
        <p>
          ${saved.length ? saved.length + ' saved' : 'No wallpapers saved for this device.'}
          ${gaps ? ' · ' + gaps + ' missing this size' : nothing}
        </p>
        ${gaps ? html`<wa-button ?disabled=${!!this.busy} @click=${this.switchView}>Fill missing wallpapers</wa-button>` : nothing}
      </div>
      ${
        blocked.length
          ? html`<details>
              <summary>Blocked (${blocked.length})</summary>
              ${blocked.map((row) => html`<p>${row.name} — ${row.notes.join(' ')}</p>`)}
            </details>`
          : nothing
      }
      <section class="sheet" aria-label="Saved wallpapers">
        ${saved.map((row) => this.card(row))}
      </section>`;
  }
  private grid() {
    const rows = this.rows!;
    if (!rows.length)
      return html`<p>
        No matching files. Save wallpapers to this server or restore exported
        files and rescan.
      </p>`;
    if (this.gallery) return this.galleryGrid(rows);
    const shown = rows.filter((r) => r.group === this.group);
    const all = shown.every((r) => r.selected);
    return html`<nav aria-label="Wallpaper groups">
        ${groups.map((g) => {
          const count = rows.filter((r) => r.group === g).length;
          return g === 'blocked' && !count
            ? nothing
            : html`<button
                aria-pressed=${g === this.group ? 'true' : 'false'}
                @click=${() => {
                  this.group = g;
                }}
              >
                ${labels[g]} (${count})
              </button>`;
        })}
      </nav>
      <div class="row">
        <p>
          ${rows.every((r) => r.group === 'saved') ? 'All wallpapers are saved for this device. Choose another device or return to Input.' : !shown.length ? 'No wallpapers in this group.' : { ready: 'No enlargement needed. Open a preview to adjust framing.', enlarge: 'These may look softer. Select each wallpaper you want to include.', saved: 'These files will stay as they are.', blocked: 'Check these files on disk, then rescan.' }[this.group]}
        </p>
        ${
          shown.length && this.group === 'ready'
            ? html`<wa-button
                appearance="outlined"
                ?disabled=${!!this.busy}
                @click=${() => {
                  shown.forEach((r) => (r.selected = !all));
                  this.requestUpdate();
                }}
                >${all ? 'Clear ready selection' : 'Select all ready'}</wa-button
              >`
            : nothing
        }
      </div>
      <section class="sheet">${shown.map((r) => this.card(r))}</section>`;
  }
  render() {
    const picked = this.selected,
      device = this.device;
    return html`<main>
        <header class="row">
          <b>shin-wallslice</b
          ><wa-button
            appearance="outlined"
            ?disabled=${!!this.busy}
            @click=${() => (this.filling ? this.switchView() : this.dispatchEvent(new Event('back')))}
            >${this.filling ? 'Back to Gallery' : 'Back to Input'}</wa-button
          >
        </header>
        <h1>${this.gallery ? 'Gallery' : 'Fill missing wallpapers'}</h1>
        ${
          this.rows
            ? html`<div class="row">
                <p>${device!.name} · ${device!.width} × ${device!.height} px</p>
                <div class="actions">
                  <wa-button
                    appearance="outlined"
                    ?disabled=${!!this.busy}
                    @click=${() => {
                      this.rows = undefined;
                      this.dock.reset();
                    }}
                    >Change device</wa-button
                  ><wa-button
                    appearance="outlined"
                    ?disabled=${!!this.busy}
                    @click=${this.scan}
                    >Rescan</wa-button
                  >
                </div>
              </div>`
            : html` ${
                  this.gallery
                    ? html`<p>
                        Choose a device to browse and download its saved
                        wallpapers.
                      </p>`
                    : html`<p>
                          Match originals and device crops by filename. Files
                          with the same wallpaper name are treated as one image.
                        </p>
                        <p>
                          Local Smart framing keeps existing colors. No AI or
                          additional OLEDify.
                        </p>`
                }
                <label for="device">Device</label
                ><select
                  id="device"
                  @change=${(e: Event) => {
                    this.target = (e.target as HTMLSelectElement).value;
                  }}
                  ?disabled=${!!this.busy}
                >
                  <option value="">Choose a device</option>
                  ${this.devices.map((d) => html`<option .selected=${d.id === this.target} value=${d.id}>${d.name} · ${d.width} × ${d.height} px</option>`)}
                </select>
                <wa-button
                  variant="brand"
                  ?disabled=${!device || !!this.busy}
                  @click=${this.scan}
                  >Scan saved wallpapers</wa-button
                >`
        }
        ${this.rows ? this.grid() : nothing}
      </main>
      <footer>
        ${
          !this.gallery && this.rows?.length
            ? html`<div class="row">
                <div>
                  ${picked.length} selected ·
                  ${picked.filter((r) => r.group === 'enlarge').length} to
                  enlarge
                  <small
                    >${this.folders ? 'Device folder' : 'Flat layout'} ·
                    ${this.folders ? device!.id + '/<name>.png' : '<name>-' + device!.id + '.png'}</small
                  >
                </div>
                <wa-button
                  variant="brand"
                  ?disabled=${!!this.busy || !picked.length}
                  @click=${this.save}
                  >Save ${picked.length} to server</wa-button
                >
              </div>`
            : nothing
        }
        ${this.busy ? html`<p>${this.busy}</p>` : nothing} ${this.dock.render()}
      </footer>
      ${this.editor()}`;
  }
  static styles = [
    activityStyles,
    cropMethodStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100dvh;
        overflow-wrap: anywhere;
      }
      * {
        box-sizing: border-box;
      }
      main {
        flex: 1;
        overflow: auto;
        padding: 0 max(5%, (100% - 1160px)/2) 2rem;
      }
      header {
        border-bottom: 1px solid var(--app-header-border);
        padding: 1rem 0;
      }
      b {
        font-size: 1.3rem;
        letter-spacing: -0.045em;
      }
      h1 {
        font-size: clamp(1.7rem, 4vw, 2.65rem);
        letter-spacing: -0.045em;
        margin: 1.75rem 0 0.25rem;
        line-height: 1.2;
      }
      p,
      article small,
      footer small {
        color: var(--app-muted);
        margin: 0.35rem 0;
      }
      article small,
      footer small,
      strong {
        display: block;
        font-size: 0.875rem;
      }
      strong {
        color: var(--app-warning);
      }
      .row,
      .actions,
      nav {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        flex-wrap: wrap;
      }
      .row {
        justify-content: space-between;
      }
      select,
      button {
        font: inherit;
        color: inherit;
        cursor: pointer;
      }
      select {
        display: block;
        margin: 0.5rem 0 1.25rem;
        max-width: 100%;
        background: var(--app-panel);
        border: 1px solid var(--app-control-border);
        border-radius: 6px;
        padding: 0.65rem;
      }
      nav {
        border-bottom: 1px solid var(--app-panel-border);
        gap: 0 1.25rem;
        margin: 1rem 0;
      }
      nav button {
        font-weight: 600;
        color: var(--app-muted);
        padding: 0.75rem 0;
        background: none;
        border: 0;
        border-bottom: 3px solid transparent;
      }
      nav [aria-pressed='true'] {
        color: var(--app-accent);
        border-color: currentColor;
      }
      .sheet {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr));
        gap: 1.75rem 1.4rem;
        margin-top: 1.1rem;
      }
      .picture,
      img {
        display: block;
        width: 100%;
        padding: 0;
        border: none;
        border-radius: 10px;
        object-fit: cover;
        background: var(--app-panel);
      }
      article {
        min-width: 0;
      }
      .summary {
        border-block: 1px solid var(--app-panel-border);
        margin: 1rem 0;
        padding: 0.7rem 0;
      }
      .caption {
        margin-top: 0.65rem;
        font-weight: 650;
      }
      .caption span {
        flex: 1 1 7rem;
      }
      summary {
        cursor: pointer;
        color: var(--app-warning);
      }
      .picture:hover,
      :focus-visible {
        outline: 3px solid var(--app-focus);
        outline-offset: 3px;
      }
      article > label,
      label[for='device'] {
        display: flex;
        gap: 0.55rem;
        align-items: center;
        font-weight: 650;
        margin-top: 0.65rem;
      }
      input {
        accent-color: var(--app-accent);
        width: 19px;
        height: 19px;
        flex: none;
        margin: 0;
      }
      footer {
        background: var(--app-panel);
        border-top: 1px solid var(--app-panel-border);
        padding: 0.75rem max(5%, (100% - 1160px)/2);
        max-height: 55dvh;
        overflow: auto;
      }
      footer p {
        text-align: center;
      }
      .activity-dock {
        position: static;
        margin: 0.5rem auto 0;
        box-shadow: none;
        width: min(100%, 32rem);
      }
      .activity-list {
        max-height: 25dvh;
      }
      dialog {
        background: var(--app-panel);
        color: inherit;
        border: none;
        border-radius: 12px;
        padding: 1.5rem;
        width: min(960px, 94vw);
      }
      dialog::backdrop {
        background: #100d20aa;
      }
      h2 {
        margin: 0;
      }
      .framing {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 12rem;
        gap: 1.5rem;
        align-items: center;
        margin: 1.25rem 0;
      }
      .controls {
        display: grid;
        gap: 1rem;
      }
      .anchors {
        justify-self: center;
      }
      .framing p {
        font-size: 0.875rem;
      }
      crop-editor {
        margin: auto;
      }
      @media (max-width: 700px) {
        dialog {
          padding: 1rem;
        }
        .framing {
          grid-template-columns: minmax(0, 1fr);
          gap: 0.75rem;
          margin: 1rem 0;
        }
        .controls {
          grid-template-columns: minmax(0, 1fr) auto;
          align-items: center;
          gap: 0.5rem;
        }
        .controls .crop-method {
          display: contents;
        }
        .anchors {
          grid-column: 2;
          grid-row: 1/3;
        }
        .smart-choice {
          padding: 0.5rem 1.25rem 0.5rem 0.5rem;
          gap: 0.25rem;
        }
        .smart-choice wa-icon {
          display: none;
        }
      }
      @media (max-width: 600px) {
        header {
          padding: 0.4rem 0;
        }
        b {
          font-size: 1.05rem;
        }
        h1 {
          margin-top: 0.75rem;
        }
        main {
          font-size: 0.875rem;
          line-height: 1.4;
        }
        .row {
          gap: 0.35rem;
        }
        .sheet {
          margin-top: 0.75rem;
        }
        nav {
          margin: 0.5rem 0;
          gap: 0 0.75rem;
          font-size: 0.85rem;
        }
        nav button {
          padding: 0.55rem 0;
        }
        footer {
          padding-block: 0.5rem;
          font-size: 0.875rem;
        }
        .activity-summary {
          padding: 0.4rem 0.75rem;
          min-height: 44px;
        }
        footer .row > div {
          display: contents;
        }
        footer small {
          order: 3;
          width: 100%;
          font-size: 0.78rem;
        }
        footer .row {
          gap: 0.35rem;
        }
      }
    `,
  ];
}
customElements.define('fill-view', FillView);
