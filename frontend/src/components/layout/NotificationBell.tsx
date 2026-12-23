import { useOptions } from '@/components/Workspace';
import { useNavigate } from 'react-router-dom';
import { Loader } from '@/components/ui/Loader';
import { useRef, useState } from 'react';
import { Bell, X, Trash2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { reminderTitle, NotificationListResponseSchema, type NotificationListResponseDto } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
export function NotificationBell() {
  const { options } = useOptions();
  const navigate = useNavigate();
  const history = (title: string) =>
    ['Resume interview practice', 'Review interview feedback'].includes(title);
  function openNotification(study = false, practice = false) {
    dialog.current?.close();
    navigate(practice ? '/interview/history' : study ? '/interview/roadmap' : '/matches');
  }
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState(1),
    [unread, setUnread] = useState(false);
  const user = useSession(),
    client = useQueryClient();
  const key = ['notifications', user?.id];
  const { data, isError, isLoading, refetch } = useQuery<NotificationListResponseDto>({
    queryKey: [...key, page, unread],
    enabled: !!user,
    retry: false,
    refetchInterval: (query) => (options.alerts && query.state.status !== 'error' ? 60_000 : false),
    queryFn: async ({ signal }) =>
      NotificationListResponseSchema.parse(
        await authorized(
          '/notifications?page=' + page + '&limit=8&unreadOnly=' + unread,
          'GET',
          undefined,
          signal,
        ),
      ),
  });
  const seen = useMutation({
    mutationFn: () => authorized('/notifications/read-all', 'POST'),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });
  const action = useMutation({
    mutationFn: async ({
      id,
      remove,
    }: {
      id?: string;
      remove?: boolean;
      open?: boolean;
      study?: boolean;
      practice?: boolean;
    }) =>
      authorized(
        !id ? '/notifications/read-all' : '/notifications/' + id + (remove ? '' : '/read'),
        !id ? 'POST' : remove ? 'DELETE' : 'PATCH',
      ),
    onSuccess: async (_, vars) => {
      if (!vars.id) setPage(1);
      else if (page > 1 && data?.items.length === 1 && (vars.remove || unread)) setPage(page - 1);
      if (vars.open) openNotification(vars.study, vars.practice);
      await client.invalidateQueries({ queryKey: key });
    },
  });
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={'Notifications' + (data ? ' · ' + data.unreadCount + ' unread' : '')}
        className="relative"
        onClick={() => {
          dialog.current?.showModal();
          if (data?.unreadCount && !seen.isPending) seen.mutate();
          else if (!seen.isPending)
            void refetch().then((r) => {
              if (r.data?.unreadCount && !seen.isPending) seen.mutate();
            });
        }}
      >
        <Bell size={19} />
        {options.alerts && !!data?.unreadCount && (
          <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-primary px-1 text-xs leading-5 text-primary-foreground">
            {data.unreadCount}
          </span>
        )}
      </Button>
      <dialog
        ref={dialog}
        aria-label="Notifications"
        className="my-0 ml-auto mr-0 h-dvh max-h-dvh w-full max-w-md overflow-auto border-l border-border bg-card text-card-foreground shadow-xl backdrop:bg-background/60"
      >
        <div className="sticky top-0 space-y-4 border-b bg-card p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">Notifications</h2>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Close notifications"
              onClick={() => dialog.current?.close()}
            >
              <X size={18} />
            </Button>
          </div>
          <div className="flex items-center justify-between text-sm">
            <label>
              <input
                type="checkbox"
                checked={unread}
                onChange={(e) => {
                  setPage(1);
                  setUnread(e.target.checked);
                }}
              />{' '}
              Unread only
            </label>
            <Button
              size="sm"
              variant="outline"
              loading={action.isPending && !action.variables.id}
              disabled={action.isPending || !data?.unreadCount}
              onClick={() => action.mutate({})}
            >
              Mark all read
            </Button>
          </div>
        </div>
        {seen.isError && (
          <p role="alert">
            Could not mark notifications read. <button onClick={() => seen.mutate()}>Retry</button>
          </p>
        )}
        {isLoading && (
          <p className="p-5">
            <Loader label="Loading…" />
          </p>
        )}
        {(isError || action.error) && (
          <p role="alert" className="p-5">
            Could not update notifications. Try again.
          </p>
        )}
        {data && !data.items.length && (
          <p className="p-5 text-sm text-muted-foreground">
            {unread ? 'All caught up.' : 'No notifications yet.'}
          </p>
        )}
        {data?.items.map((n) => (
          <article
            key={n.id}
            className={
              'space-y-1 border-b border-border p-2 text-sm ' + (n.isRead ? '' : 'bg-primary/10')
            }
          >
            <button
              type="button"
              className="block w-full space-y-2 rounded-xl p-3 text-left transition hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              disabled={action.isPending}
              onClick={() =>
                n.isRead
                  ? openNotification(n.title === reminderTitle, history(n.title))
                  : action.mutate({
                      id: n.id,
                      open: true,
                      practice: history(n.title),
                      study: n.title === reminderTitle,
                    })
              }
            >
              <span className="block font-semibold">
                {!n.isRead && <span className="mr-2 inline-block size-2 rounded-full bg-primary" />}
                {n.title}
              </span>
              <span className="block break-words">{n.body}</span>
              <time className="block text-xs text-muted-foreground">
                {new Date(n.createdAt).toLocaleString()}
              </time>
              {action.isPending && action.variables.open && action.variables.id === n.id ? (
                <Loader
                  label={
                    history(n.title)
                      ? 'Opening practice…'
                      : n.title === reminderTitle
                        ? 'Opening study plan…'
                        : 'Opening matches…'
                  }
                />
              ) : (
                <span className="block text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                  {history(n.title)
                    ? 'Open practice history'
                    : n.title === reminderTitle
                      ? 'View study plan →'
                      : 'View matches →'}
                </span>
              )}
            </button>
            <div className="flex justify-end gap-2">
              {!n.isRead && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={action.isPending}
                  loading={
                    action.isPending &&
                    action.variables.id === n.id &&
                    !action.variables.open &&
                    !action.variables.remove
                  }
                  onClick={() => action.mutate({ id: n.id })}
                >
                  Mark as read
                </Button>
              )}
              <Button
                aria-label={'Delete ' + n.title}
                variant="ghost"
                size="sm"
                disabled={action.isPending}
                loading={
                  action.isPending && action.variables.id === n.id && action.variables.remove
                }
                onClick={() => action.mutate({ id: n.id, remove: true })}
              >
                <Trash2 size={15} />
                Delete
              </Button>
            </div>
          </article>
        ))}
        {data && (page > 1 || data.total > data.limit) && (
          <div className="flex justify-between p-4">
            <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <Button disabled={page * data.limit >= data.total} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        )}
      </dialog>
    </>
  );
}
