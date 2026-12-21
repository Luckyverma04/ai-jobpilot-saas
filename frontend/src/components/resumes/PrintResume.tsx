import { createPortal } from 'react-dom';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { DerivedSchema, type StudioVersion } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import './studio.css';

function download(row: StudioVersion, markdown: boolean) {
  const text = row.content
    .map((l) => {
      if (!markdown) return l.text;
      const escaped = l.text.replace(/[\\<>[\]*_#\x60]/g, (chr) => '\\' + chr);
      return l.text.replace(/:$/, '') === l.section ? '## ' + escaped : escaped;
    })
    .join(markdown ? '  \n' : '\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([text], { type: markdown ? 'text/markdown' : 'text/plain' }),
  );
  a.download = row.label + (markdown ? '.md' : '.txt');
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function PrintResume() {
  const { id } = useParams();
  const user = useSession();
  const query = useQuery({
    queryKey: ['studio-print', user?.id, id],
    queryFn: async () => DerivedSchema.parse(await authorized('/resumes/derived/' + id)),
  });
  const row = query.data;
  if (query.isError) return <Button onClick={() => void query.refetch()}>Retry preview</Button>;
  if (!row) return <p role="status">Preparing preview…</p>;
  const page = (
    <article className={'cv-sheet ' + row.templateId}>
      {row.content.map((l) =>
        l.text.replace(/:$/, '') === l.section ? (
          <h2 key={l.id}>{l.text}</h2>
        ) : (
          <p key={l.id}>{l.text}</p>
        ),
      )}
    </article>
  );
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">{row.label}</h1>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => window.print()}>Export PDF</Button>
        <Button variant="outline" onClick={() => download(row, false)}>
          Download TXT
        </Button>
        <Button variant="outline" onClick={() => download(row, true)}>
          Markdown
        </Button>
        <a className="self-center underline" href="/resumes">
          Back to resumes
        </a>
      </div>
      <p>Select Save as PDF in the print dialog. Turn off browser headers and footers.</p>
      {page}
      {createPortal(
        <div className="cv-print" aria-hidden="true">
          {page}
        </div>,
        document.body,
      )}
    </div>
  );
}
