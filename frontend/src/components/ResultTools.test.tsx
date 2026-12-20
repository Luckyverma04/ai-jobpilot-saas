import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Results, Pick, Sheet } from './ResultTools';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('exports only selected rows, escapes quotes and protects formula cells', async () => {
  vi.useFakeTimers();
  let blob!: Blob;
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL(b: Blob) {
        blob = b;
        return 'blob:test';
      }
      static override revokeObjectURL = revoke;
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  render(
    <Results
      name="jobs"
      columns={['Title']}
      rows={[
        { id: '1', values: ['=A1,"test"'] },
        { id: '2', values: ['Other'] },
      ]}
    >
      <Pick id="1" label="A" />
      <Pick id="2" label="B" />
    </Results>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Selection and export' }));
  fireEvent.click(screen.getByLabelText('Select page'));
  fireEvent.click(screen.getByLabelText('Select B'));
  fireEvent.click(screen.getByText('Export selected CSV'));
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(revoke).toHaveBeenCalledWith('blob:test');
  vi.useRealTimers();
  const reader = new FileReader();
  const value = await new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsText(blob);
  });
  expect(value).toBe('"Title"\r\n"\'=A1,""test"""');
});

it('prevents dismissal while busy and restores focus on unmount', () => {
  const close = vi.fn();
  const trigger = render(<button>Details</button>).getByText('Details');
  trigger.focus();
  const panel = (busy: boolean) => (
    <Sheet title="Job" close={close} busy={busy}>
      Content
    </Sheet>
  );
  const view = render(panel(true));
  const cancel = () =>
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
  cancel();
  expect(close).not.toHaveBeenCalled();
  view.rerender(panel(false));
  screen.getByText('Close').focus();
  cancel();
  expect(close).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(document.activeElement).toBe(trigger);
});
