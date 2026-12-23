import { FallbackText } from '@/components/privacy/DeterministicNotice';
import { ToolDrawer } from '@/components/ToolDrawer';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { EvaluateTurnResponseSchema } from '@jobpilot/shared';
import { authorized } from '@/api/client';
export function PracticeAnswer({ id, ai, max }: { id: string; ai: boolean; max: number }) {
  const [answer, setAnswer] = useState('');
  const [useAi, enable] = useState(false);
  const [key, resetKey] = useState(() => globalThis.crypto?.randomUUID?.());
  const qc = useQueryClient();
  const submit = useMutation({
    mutationFn: async () =>
      EvaluateTurnResponseSchema.parse(
        await authorized('/interview/questions/' + id + '/evaluate', 'POST', {
          answer,
          useAi: useAi && ai,
          idempotencyKey: key,
        }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['practice-progress'] });
      void qc.invalidateQueries({ queryKey: ['interview', 'questions'] });
    },
  });
  function change() {
    submit.reset();
    resetKey(globalThis.crypto?.randomUUID?.());
  }
  const result = submit.data;
  return (
    <ToolDrawer title="Practice an answer" label={<>Practice an answer</>}>
      <fieldset className="mt-3 space-y-2" disabled={submit.isPending}>
        <label>
          Answer
          <textarea
            className="field"
            maxLength={max}
            value={answer}
            onChange={(e) => {
              change();
              setAnswer(e.target.value);
            }}
          />
        </label>
        {ai && (
          <label className="block">
            <input
              type="checkbox"
              checked={useAi}
              onChange={(e) => {
                change();
                enable(e.target.checked);
              }}
            />{' '}
            Use AI feedback (1 credit on success)
          </label>
        )}
        <button
          type="button"
          className="rounded-lg bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50"
          disabled={answer.trim().length < 3 || submit.isSuccess}
          onClick={() => submit.mutate()}
        >
          {submit.isPending ? 'Reviewing…' : 'Review my answer'}
        </button>
      </fieldset>
      {submit.isError && (
        <p role="alert" className="text-sm text-destructive">
          {submit.error.message}{' '}
          <a className="underline" href="/billing">
            Check allowances
          </a>
        </p>
      )}
      {result && (
        <div role="status" className="mt-3 space-y-1">
          <b>
            {result.evaluation.score}% ·{' '}
            {result.aiAssisted ? 'AI assisted' : 'Limited rubric feedback'}
          </b>
          <p>
            <FallbackText text={result.fallbackReason} />
          </p>
          {result.evaluation.suggestedImprovements.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
          <a className="text-primary underline" href="/interview/analytics">
            Review progress
          </a>
        </div>
      )}
    </ToolDrawer>
  );
}
