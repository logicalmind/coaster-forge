/**
 * CoasterForge — Load-park dialog (Lane 3, T7.3, M7 persistence UI).
 *
 * A native `<dialog>` opened by the top-bar Load button. Loading replaces
 * the current park (destructive), so the dialog opens with **Cancel
 * focused** (Modern Web Guidance) and discloses the transient reset in its
 * description: finances, buildings, research and the scenario clock are
 * restored from the save, while guests, ride queues and live ride activity
 * reset to a clean idle state.
 *
 * Two load paths, both routed through `handlers` (main.ts owns the
 * SaveLoadManager and performs the atomic load + announcements):
 *
 *   • "Load browser save" — restores the bounded `localStorage` slot
 *     written by the Save button. Disabled (with an explanatory title)
 *     when no slot exists; the meta line shows when it was saved.
 *   • "Import .json file…" — opens a native hidden `<input type="file"
 *     accept=".json,application/json">`; the chosen `File` is handed to
 *     main.ts, which bounds-checks the size against
 *     `SaveLoadManager.maxBytes` before reading it. The dialog stays open
 *     if the OS file picker is dismissed.
 *
 * Escape / Cancel close the dialog without loading (native dialog handling —
 * no custom focus trap). `onOpened` / `onClosed` let main.ts pause the
 * simulation and suppress app keyboard shortcuts while the modal is open.
 */

/** Meta describing the browser save slot when the dialog opens. */
export interface SaveLoadDialogMeta {
  /** True when a bounded `localStorage` save slot exists. */
  readonly hasBrowserSave: boolean;
  /** Human label for the slot ("Saved 2 min ago"); null when unknown. */
  readonly savedAtLabel: string | null;
}

/** User-intent callbacks routed back to the app (main.ts owns SaveLoadManager). */
export interface SaveLoadDialogHandlers {
  /** "Load browser save" activated (main.ts reads the slot + loadJson). */
  onBrowserLoadRequested(): void;
  /** A .json file was chosen in the native file picker. */
  onFileChosen(file: File): void;
  /** The dialog opened (main.ts pauses the sim + suppresses app shortcuts). */
  onOpened(): void;
  /** The dialog closed by any means (main.ts restores the sim speed). */
  onClosed(): void;
}

/**
 * The Load-park dialog. Built once; `open(meta)` refreshes the browser-save
 * row and shows the modal.
 */
export class SaveLoadDialog {
  private readonly handlers: SaveLoadDialogHandlers;
  private readonly abort = new AbortController();
  private readonly dialog: HTMLDialogElement;
  private readonly browserButton: HTMLButtonElement;
  private readonly browserMeta: HTMLElement;
  private readonly fileButton: HTMLButtonElement;
  private readonly fileInput: HTMLInputElement;
  private readonly cancelButton: HTMLButtonElement;

  constructor(handlers: SaveLoadDialogHandlers) {
    this.handlers = handlers;
    const listenerOptions = { signal: this.abort.signal };

    this.dialog = document.createElement('dialog');
    this.dialog.className = 'cf-dialog cf-save-load-dialog';
    this.dialog.setAttribute('aria-labelledby', 'cf-load-title');
    this.dialog.setAttribute('aria-describedby', 'cf-load-desc');

    const head = document.createElement('header');
    head.className = 'cf-dialog-head';
    const title = document.createElement('h2');
    title.id = 'cf-load-title';
    title.textContent = 'Load park';
    const description = document.createElement('p');
    description.id = 'cf-load-desc';
    description.className = 'cf-dialog-desc';
    description.textContent =
      'Loading replaces the current park. Finances, buildings, research and ' +
      'the scenario clock are restored from the save; guests, ride queues ' +
      'and live ride activity reset to a clean idle state.';
    head.append(title, description);

    const actions = document.createElement('div');
    actions.className = 'cf-load-actions';

    this.browserButton = document.createElement('button');
    this.browserButton.type = 'button';
    this.browserButton.className = 'cf-btn cf-btn--primary';
    this.browserButton.dataset.action = 'load-browser';
    this.browserButton.textContent = 'Load browser save';
    this.browserButton.addEventListener(
      'click',
      () => {
        this.handlers.onBrowserLoadRequested();
        this.dialog.close();
      },
      listenerOptions,
    );
    this.browserMeta = document.createElement('p');
    this.browserMeta.className = 'cf-load-meta';
    this.browserMeta.dataset.hud = 'load-browser-meta';
    this.browserMeta.textContent = 'No save stored in this browser yet.';

    this.fileButton = document.createElement('button');
    this.fileButton.type = 'button';
    this.fileButton.className = 'cf-btn';
    this.fileButton.dataset.action = 'load-file';
    this.fileButton.textContent = 'Import .json file…';
    this.fileButton.title =
      'Choose a CoasterForge .json save file exported by the Save button';
    this.fileButton.addEventListener(
      'click',
      () => this.fileInput.click(),
      listenerOptions,
    );

    // Native file picker: hidden implementation detail (never tabbable,
    // outside the dialog so no a11y tree surprises); the visible button
    // above is the accessible control.
    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = '.json,application/json';
    this.fileInput.className = 'visually-hidden';
    this.fileInput.tabIndex = -1;
    this.fileInput.dataset.action = 'load-file-input';
    this.fileInput.addEventListener(
      'change',
      () => {
        const file = this.fileInput.files?.[0];
        // Reset first so re-choosing the same file fires `change` again.
        this.fileInput.value = '';
        if (!file) return; // picker dismissed / empty selection
        this.handlers.onFileChosen(file);
        this.dialog.close();
      },
      listenerOptions,
    );
    document.body.append(this.fileInput);

    actions.append(this.browserButton, this.browserMeta, this.fileButton);

    const foot = document.createElement('footer');
    foot.className = 'cf-dialog-foot';
    this.cancelButton = document.createElement('button');
    this.cancelButton.type = 'button';
    this.cancelButton.className = 'cf-btn';
    this.cancelButton.dataset.action = 'load-cancel';
    this.cancelButton.textContent = 'Cancel';
    this.cancelButton.title = 'Close without loading';
    this.cancelButton.addEventListener(
      'click',
      () => this.dialog.close(),
      listenerOptions,
    );
    foot.append(this.cancelButton);

    this.dialog.append(head, actions, foot);
    document.body.append(this.dialog);

    this.dialog.addEventListener('close', () => this.handlers.onClosed(), {
      signal: this.abort.signal,
    });
  }

  /** True while the dialog is open. */
  isOpen(): boolean {
    return this.dialog.open;
  }

  /** Show the dialog with the current browser-save slot state. */
  open(meta: SaveLoadDialogMeta): void {
    if (this.dialog.open) return;
    this.browserButton.disabled = !meta.hasBrowserSave;
    this.browserButton.title = meta.hasBrowserSave
      ? 'Replace the current park with the browser save'
      : 'No save stored in this browser yet — use Save first, or import a .json file.';
    this.browserMeta.textContent = meta.hasBrowserSave
      ? meta.savedAtLabel !== null
        ? meta.savedAtLabel
        : 'Saved park in this browser.'
      : 'No save stored in this browser yet.';
    this.dialog.showModal();
    this.handlers.onOpened();
    // Destructive confirmation: focus the safe option (Cancel).
    this.cancelButton.focus();
  }

  /** Remove the dialog, the hidden file input + listeners (teardown). */
  dispose(): void {
    this.abort.abort();
    this.dialog.remove();
    this.fileInput.remove();
  }
}