import { css, html } from 'lit';
import '@awesome.me/webawesome/dist/components/icon/icon.js';
import aiSparkles from './assets/ai-sparkles.svg';
import type { Anchor, Crop } from '../../server/src/protocol.js';

export type LocalMethod = Anchor | 'entropy';

export function anchoredCrop(
  c: Crop,
  width: number,
  height: number,
  anchor: Anchor,
): Crop {
  return {
    ...c,
    left: Math.round(
      (width - c.width) *
        (anchor.includes('left') ? 0 : anchor.includes('right') ? 1 : 0.5),
    ),
    top: Math.round(
      (height - c.height) *
        (anchor.includes('top') ? 0 : anchor.includes('bottom') ? 1 : 0.5),
    ),
  };
}

export function cropMethods(
  choice: LocalMethod | 'ai',
  select: (choice: LocalMethod | 'ai') => void,
  aiEnabled = false,
) {
  return html`<div class="crop-method">
    <div class="smart-choices">
      ${(['ai', 'entropy'] as const)
        .filter((method) => method !== 'ai' || aiEnabled)
        .map(
          (method) =>
            html` <label class="crop-choice smart-choice">
              <input
                type="radio"
                name="method"
                aria-label=${`Smart (${method === 'ai' ? 'AI' : 'entropy'})`}
                .checked=${choice === method}
                @change=${() => select(method)}
              />
              <wa-icon src=${aiSparkles} aria-hidden="true"></wa-icon>
              <span class="smart-label"
                >Smart
                <small>(${method === 'ai' ? 'AI' : 'entropy'})</small></span
              >
            </label>`,
        )}
    </div>

    <div class="anchors">
      ${(
        [
          'top-left',
          'top-right',
          'center',
          'bottom-left',
          'bottom-right',
        ] as Anchor[]
      ).map(
        (a) =>
          html`<label class="crop-choice ${a}">
            <input
              type="radio"
              name="method"
              aria-label=${a.replace('-', ' ')}
              .checked=${choice === a}
              @change=${() => select(a)}
            /><span class="anchor-mark" aria-hidden="true"></span>
            <span class="sr-only">${a.replace('-', ' ')}</span>
          </label>`,
      )}
    </div>
  </div>`;
}

export const cropMethodStyles = css`
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .crop-method {
    display: grid;
    gap: 1rem;
  }
  .smart-choices {
    display: grid;
    gap: 0.5rem;
  }
  .crop-choice {
    position: relative;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border: 1px solid transparent;
    border-radius: 4px;
    cursor: pointer;
    color: var(--app-text);
  }
  .crop-choice input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }
  .crop-choice:has(:checked) {
    background: var(--app-selected);
    border-color: var(--app-accent);
    box-shadow: inset 0 0 0 1px var(--app-accent);
  }
  .crop-choice:has(:checked)::after {
    content: '✓';
    position: absolute;
    right: 7px;
    bottom: 6px;
    font-size: 0.875rem;
    font-weight: 700;
    line-height: 1;
    pointer-events: none;
  }
  .anchors .crop-choice:has(:checked)::after {
    right: 2px;
    bottom: 2px;
    font-size: 0.75rem;
  }
  .crop-choice:has(:focus-visible) {
    outline: 3px solid var(--app-focus);
    outline-offset: 3px;
    z-index: 1;
  }
  .crop-choice:hover {
    background: var(--app-selected);
  }
  .smart-choice {
    width: 100%;
    min-height: 48px;
    height: auto;
    padding: 0.75rem 2rem 0.75rem 0.75rem;
    display: flex;
    gap: 0.75rem;
    border-color: var(--app-control-border);
    background: var(--app-control);
    font-size: 0.875rem;
  }
  .smart-choice wa-icon {
    font-size: 1.25rem;
    color: var(--app-accent);
  }
  .smart-label small {
    font: inherit;
  }
  .anchors {
    display: grid;
    grid-template: repeat(3, 44px) / repeat(3, 44px);
    width: max-content;
    border: 1px solid var(--app-control-border);
    background: var(--app-control);
    border-radius: 4px;
  }
  .top-left {
    grid-area: 1 / 1;
  }
  .top-right {
    grid-area: 1 / 3;
  }
  .center {
    grid-area: 2 / 2;
  }
  .bottom-left {
    grid-area: 3 / 1;
  }
  .bottom-right {
    grid-area: 3 / 3;
  }
  .anchor-mark {
    width: 13px;
    height: 13px;
    border: 2px solid currentColor;
    pointer-events: none;
  }
  .top-left .anchor-mark {
    border-width: 2px 0 0 2px;
  }
  .top-right .anchor-mark {
    border-width: 2px 2px 0 0;
  }
  .bottom-left .anchor-mark {
    border-width: 0 0 2px 2px;
  }
  .bottom-right .anchor-mark {
    border-width: 0 2px 2px 0;
  }
  .center .anchor-mark {
    border-radius: 50%;
  }
`;
