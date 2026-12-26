import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { AuthSessionSchema } from '@jobpilot/shared';
import { ApiClientError, authorized, publicPost, setSession, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/PagePrimitives';

/** The server ends the file with what it could not include, so only the end has to be read. */
const TAIL_BYTES = 64 * 1024;
async function warningsIn(file: Blob): Promise<string[]> {
  const tail = await file.slice(-TAIL_BYTES).text();
  const start = tail.lastIndexOf('"unavailable":');
  if (start < 0) return [];
  try {
    const { warnings } = JSON.parse('{' + tail.slice(start)) as { warnings?: unknown };
    return Array.isArray(warnings) ? warnings.filter((w) => typeof w === 'string') : [];
  } catch {
    return [];
  }
}

async function download() {
  const file = (await authorized('/profile/export', 'GET', undefined, undefined, true)) as Blob;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = 'jobpilot-export-' + new Date().toISOString().slice(0, 10) + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  return warningsIn(file);
}

export function DataExport() {
  const user = useSession();
  const [askPassword, setAskPassword] = useState(false);
  const [password, setPassword] = useState('');
  const save = useMutation({
    mutationFn: async (entered: string) => {
      // The server wants a recent password entry: sign in again, then download.
      if (entered && user)
        setSession(
          AuthSessionSchema.parse(
            await publicPost('login', { email: user.email, password: entered }),
          ),
        );
      return download();
    },
    onSuccess: () => {
      setAskPassword(false);
      setPassword('');
    },
    onError: (error) => {
      if (error instanceof ApiClientError && error.code === 'REAUTH_REQUIRED') setAskPassword(true);
    },
  });
  const failed =
    save.error && !(save.error instanceof ApiClientError && save.error.code === 'REAUTH_REQUIRED');

  return (
    <div className="lg:col-span-2">
      <Section
        title="Download my data"
        description="A JSON file with your account, profile, resumes, job activity, interview practice and messages."
      >
        <form
          className="space-y-3 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(askPassword ? password : '');
          }}
        >
          {askPassword && (
            <>
              <p role="status">Enter your password to confirm it is you.</p>
              <label className="block max-w-sm font-medium">
                Password
                <input
                  className="field"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
            </>
          )}
          <Button type="submit" size="sm" variant="outline" loading={save.isPending}>
            Download my data
          </Button>
          {save.isSuccess &&
            (save.data.length ? (
              <div role="alert">
                <p className="font-medium">Your download has started, but it is not complete.</p>
                <ul className="list-disc pl-5">
                  {save.data.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p role="status">Your download has started.</p>
            ))}
          {failed && (
            <p role="alert" className="text-destructive">
              {save.error.message}
            </p>
          )}
        </form>
      </Section>
    </div>
  );
}
