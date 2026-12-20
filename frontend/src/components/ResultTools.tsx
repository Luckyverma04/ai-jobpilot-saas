import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Download, X } from 'lucide-react';
type Cell = string | number | null | undefined;
export function downloadRows(name: string, headers: string[], rows: Cell[][]) {
  const csv = [headers, ...rows]
    .map((row) =>
      row
        .map((v) => {
          const s = String(v ?? '');
          return (
            '"' +
            (s.charCodeAt(0) < 32 || /^[=+@-]/.test(s.trimStart()) ? "'" : '') +
            s.replace(/"/g, '""') +
            '"'
          );
        })
        .join(','),
    )
    .join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function useExport() {
  const [exporting, set] = useState(false);
  const [error, fail] = useState(false);
  const lock = useRef(false);
  async function run(work: () => void) {
    if (lock.current) return;
    lock.current = true;
    set(true);
    fail(false);
    try {
      work();
    } catch {
      fail(true);
    } finally {
      // Keep the native download inside the user gesture and suppress rapid double clicks.
      await new Promise((resolve) => setTimeout(resolve, 240));
      set(false);
      lock.current = false;
    }
  }
  return { exporting, run, error };
}
const Picks = createContext<{ ids: string[]; toggle: (id: string) => void }>({
  ids: [],
  toggle: () => {},
});
export function Pick({ id, label }: { id: string; label: string }) {
  const { ids, toggle } = useContext(Picks);
  return (
    <input
      aria-label={'Select ' + label}
      className="pick"
      type="checkbox"
      checked={ids.includes(id)}
      onChange={() => toggle(id)}
    />
  );
}
export function Results({
  name,
  columns,
  rows,
  children,
}: {
  name: string;
  columns: string[];
  rows: { id: string; values: Cell[] }[];
  children: ReactNode;
}) {
  const [tools, showTools] = useState(false);
  const [ids, set] = useState<string[]>([]);
  const csv = useExport();
  const chosen = rows.filter((row) => ids.includes(row.id));
  const toggle = (id: string) =>
    set((old) => (old.includes(id) ? old.filter((x) => x !== id) : [...old, id]));
  return (
    <Picks.Provider value={{ ids, toggle }}>
      <div className="results">
        {!!rows.length && (
          <>
            <button
              type="button"
              className="tool-drawer-trigger"
              aria-haspopup="dialog"
              aria-expanded={tools}
              onClick={() => showTools(true)}
            >
              <Download size={16} />
              Selection and export{chosen.length ? ' · ' + chosen.length : ''}
            </button>
            <Sheet
              title="Selection and export"
              open={tools}
              close={() => showTools(false)}
              busy={csv.exporting}
            >
              <p>{chosen.length || rows.length} rows ready to export from this page.</p>
              <div className="flex flex-wrap items-center gap-4">
                <label>
                  <input
                    type="checkbox"
                    checked={chosen.length === rows.length}
                    onChange={(e) => set(e.target.checked ? rows.map((r) => r.id) : [])}
                  />{' '}
                  {chosen.length ? chosen.length + ' selected' : 'Select page'}
                </label>
                <button
                  type="button"
                  disabled={csv.exporting}
                  aria-busy={csv.exporting}
                  onClick={() =>
                    csv.run(() =>
                      downloadRows(
                        name,
                        columns,
                        (chosen.length ? chosen : rows).map((r) => r.values),
                      ),
                    )
                  }
                >
                  <Download size={15} />
                  {csv.exporting
                    ? 'Exporting…'
                    : chosen.length
                      ? 'Export selected CSV'
                      : 'Export page CSV'}
                </button>
                {csv.error && <span role="alert">Export failed. Try again.</span>}
              </div>
            </Sheet>
          </>
        )}
        {children}
      </div>
    </Picks.Provider>
  );
}
export function Sheet({
  id,
  title,
  close,
  children,
  busy = false,
  open = true,
}: {
  id?: string;
  title: string;
  close: () => void;
  children: ReactNode;
  busy?: boolean;
  open?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdrop = useRef(false);
  useEffect(() => {
    if (!open) return;
    const focus = document.activeElement;
    const d = ref.current!;
    if (d.showModal) d.showModal();
    else d.open = true;
    d.querySelector<HTMLElement>('[data-initial-focus]')?.focus({
      preventScroll: true,
    });
    return () => {
      if (d.close) d.close();
      else d.open = false;
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
    };
  }, [open]);
  return (
    <dialog
      id={id}
      className="side-sheet"
      onPointerDown={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        backdrop.current =
          e.target === e.currentTarget &&
          (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
      }}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        if (
          !busy &&
          backdrop.current &&
          e.target === e.currentTarget &&
          (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        )
          close();
        backdrop.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Tab') return;
        const items = Array.from(
          e.currentTarget.querySelectorAll<HTMLElement>(
            'a[href],button,input,select,textarea,[tabindex]',
          ),
        ).filter(
          (el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length,
        );
        const first = items[0],
          last = items.at(-1);
        if (!first || !last) {
          e.preventDefault();
          return;
        }
        if (e.shiftKey && e.target === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && e.target === last) {
          e.preventDefault();
          first.focus();
        }
      }}
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <strong>{title}</strong>
        <button type="button" disabled={busy} onClick={close}>
          <X size={16} />
          Close
        </button>
      </header>
      <div className="space-y-4 p-4 sm:p-6">
        {busy && (
          <p role="status" className="drawer-progress">
            Working…
          </p>
        )}
        {children}
      </div>
    </dialog>
  );
}
