import { Loader } from '@/components/ui/Loader';
import { useRef, useState } from 'react';
import { Bell, X, Trash2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NotificationListResponseSchema } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';
import { Button } from '@/components/ui/button';
export function NotificationBell() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState(1),
    [unread, setUnread] = useState(false);
  const user = useSession(),
    client = useQueryClient();
  const key = ['notifications', user?.id];
  const { data, isError, isLoading, refetch } = useQuery({
    queryKey: [...key, page, unread],
    enabled: !!user,
    refetchInterval: 20000,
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
  const action = useMutation({
    mutationFn: async ({ id, remove }: { id?: string; remove?: boolean }) =>
      authorized(
        !id ? '/notifications/read-all' : '/notifications/' + id + (remove ? '' : '/read'),
        !id ? 'POST' : remove ? 'DELETE' : 'PATCH',
      ),
    onSuccess: async (_, vars) => {
      if (!vars.id) setPage(1);
      else if (page > 1 && data?.items.length === 1 && (vars.remove || unread)) setPage(page - 1);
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
          void refetch();
        }}
      >
        <Bell size={19} />
        {!!data?.unreadCount && (
          <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-primary px-1 text-xs leading-5 text-white">
            {data.unreadCount}
          </span>
        )}
      </Button>
      <dialog
        ref={dialog}
        aria-label="Notifications"
        className="my-0 ml-auto mr-0 h-dvh max-h-dvh w-full max-w-md overflow-auto bg-card text-card-foreground shadow-xl backdrop:bg-slate-950/30"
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
              disabled={action.isPending || !data?.unreadCount}
              onClick={() => action.mutate({})}
            >
              Mark all read
            </Button>
          </div>
        </div>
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
            className={'space-y-2 border-b p-5 text-sm ' + (n.isRead ? '' : 'bg-blue-50/70')}
          >
            <h3 className="font-semibold">
              {!n.isRead && <span className="mr-2 inline-block size-2 rounded-full bg-primary" />}
              {n.title}
            </h3>
            <p className="break-words">{n.body}</p>
            <time className="block text-xs text-muted-foreground">
              {new Date(n.createdAt).toLocaleString()}
            </time>
            <div className="flex justify-end gap-2">
              {!n.isRead && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={action.isPending}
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
