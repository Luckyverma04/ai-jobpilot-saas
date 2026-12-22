import { useId, useState, type ReactNode } from 'react';
import { PanelRightOpen } from 'lucide-react';
import { Sheet } from './ResultTools';

// Keep drafts and the parent form's registered controls mounted between visits.
export function ToolDrawer({
  title,
  label,
  children,
}: {
  title: string;
  label?: ReactNode;
  children: ReactNode;
}) {
  const [open, set] = useState(false);
  const id = useId();
  return (
    <>
      <button
        type="button"
        className="tool-drawer-trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={id}
        onClick={() => set(true)}
      >
        <PanelRightOpen aria-hidden size={16} />
        {label ?? title}
      </button>
      <Sheet id={id} open={open} title={title} close={() => set(false)}>
        <div
          className="space-y-5 rounded-xl bg-background p-4"
          onClick={(e) => {
            if (e.target instanceof Element && e.target.closest('a[href]')) set(false);
          }}
        >
          {children}
        </div>
      </Sheet>
    </>
  );
}
