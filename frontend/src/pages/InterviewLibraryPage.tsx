import { EmptyState, ErrorState, PageError, PageLoading } from '@/components/ui/States';
import { ToolDrawer } from '@/components/ToolDrawer';
import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { KnowledgeSourceType } from '@jobpilot/shared';
import {
  Bookmark,
  BookOpen,
  Clock,
  FileText,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { ApiClientError, useSession } from '@/api/client';
import { InterviewSubNav } from '@/components/interview/InterviewSubNav';
import { PageHeader } from '@/components/ui/PagePrimitives';
import {
  useAddKnowledgeDocument,
  useDeleteKnowledgeDocument,
  useInterviewFeatures,
  useKnowledgeLibrary,
  useReindexKnowledgeDocument,
  useSearchKnowledgeLibrary,
  useToggleSaveKnowledgeDocument,
  useUploadKnowledgeDocument,
} from '@/components/interview/useInterview';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/Loader';
import { Skeleton } from '@/components/ui/skeleton';

export default function InterviewLibraryPage() {
  const user = useSession();
  const {
    data: features,
    isLoading: featuresLoading,
    isError: featuresError,
    refetch: refetchFeatures,
    isFetching: featuresFetching,
  } = useInterviewFeatures();

  const canLoad = Boolean(user?.emailVerified && features?.prepEnabled && features?.ragEnabled);
  const {
    data: library,
    isLoading: libLoading,
    isError: libError,
    refetch: refetchLib,
    isFetching: libFetching,
  } = useKnowledgeLibrary(canLoad);

  const addMutation = useAddKnowledgeDocument();
  const uploadMutation = useUploadKnowledgeDocument();
  const searchMutation = useSearchKnowledgeLibrary();
  const reindexMutation = useReindexKnowledgeDocument();
  const saveMutation = useToggleSaveKnowledgeDocument();
  const deleteMutation = useDeleteKnowledgeDocument();

  const [query, setQuery] = useState('');
  const [topicFilter, setTopicFilter] = useState('');
  const [savedOnly, setSavedOnly] = useState(false);

  const [noteTitle, setNoteTitle] = useState('');
  const [noteTopic, setNoteTopic] = useState('Backend');
  const [noteType, setNoteType] = useState<Exclude<KnowledgeSourceType, 'CODE'>>('NOTES');
  const [noteVideoId, setNoteVideoId] = useState('');
  const [noteContent, setNoteContent] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadTopic, setUploadTopic] = useState('Architecture');

  const [banner, setBanner] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (featuresLoading) {
    return <PageLoading label="Loading learning library" />;
  }

  if (featuresError || !features) {
    return (
      <PageError
        title="Learning Library unavailable"
        message="Could not load interview feature configuration."
        retrying={featuresFetching}
        onRetry={() => void refetchFeatures()}
      />
    );
  }

  if (!features.prepEnabled || !features.ragEnabled) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <InterviewSubNav />
        <Card>
          <CardHeader>
            <CardTitle>Knowledge Library & RAG disabled</CardTitle>
            <CardDescription>
              This workspace currently keeps ContextVault retrieval and private document indexing
              disabled via environment configuration.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <Link to="/interview">Back to Overview</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!user?.emailVerified) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Card>
          <CardHeader>
            <CardTitle>Verify your email first</CardTitle>
            <CardDescription>
              Complete email verification before indexing private study materials.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild>
              <Link to="/verify-email">Verify email</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  async function handleSearch(e: FormEvent) {
    e.preventDefault();
    if (searchMutation.isPending || query.trim().length < 2) return;
    setErrorMsg(null);
    setBanner(null);
    try {
      await searchMutation.mutateAsync({
        query: query.trim(),
        ...(topicFilter ? { topic: topicFilter } : {}),
      });
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Search failed.');
    }
  }

  async function handleAddNote(e: FormEvent) {
    e.preventDefault();
    if (addMutation.isPending) return;
    setErrorMsg(null);
    setBanner(null);
    try {
      const created = await addMutation.mutateAsync({
        title: noteTitle.trim(),
        topic: noteTopic.trim() || 'General',
        sourceType: noteType,
        content: noteContent.trim(),
        ...(noteVideoId.trim() ? { videoId: noteVideoId.trim() } : {}),
        visibility: 'PRIVATE',
      });
      setNoteTitle('');
      setNoteContent('');
      setNoteVideoId('');
      setBanner(
        `Indexed "${created.title}" (${created.chunkCount} chunks, private to your account).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Could not save study note.');
    }
  }

  async function handleUploadSubmit(e: FormEvent) {
    e.preventDefault();
    const file = fileInputRef.current?.files?.[0];
    if (!file || uploadMutation.isPending) return;
    setErrorMsg(null);
    setBanner(null);
    const form = new FormData();
    form.append('file', file);
    if (uploadTitle.trim()) form.append('title', uploadTitle.trim());
    if (uploadTopic.trim()) form.append('topic', uploadTopic.trim());
    try {
      const created = await uploadMutation.mutateAsync(form);
      setUploadTitle('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setBanner(`Uploaded & indexed "${created.title}" (${created.chunkCount} chunks).`);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'File upload failed validation.');
    }
  }

  const allDocs = library?.documents ?? [];
  const filteredDocs = allDocs.filter((d) => {
    if (savedOnly && !d.isSaved) return false;
    if (topicFilter && d.topic !== topicFilter) return false;
    return true;
  });

  const searchResult = searchMutation.data;

  return (
    <div className="space-y-6">
      <InterviewSubNav />
      <PageHeader
        title="Learning Library & RAG Retrieval"
        subtitle="Index private notes, PDFs, Markdown docs, or transcripts and retrieve verifiable citations by page or timestamp."
        icon={BookOpen}
      />

      {/* Knowledge Search & Citations */}
      <ToolDrawer title="Search library and citations">
        <Card className="border-border shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Search className="h-4 w-4 text-primary" />
              Search Knowledge Base
            </CardTitle>
            <CardDescription>
              Searches only your private documents and administrator-approved shared study
              resources. Mode:{' '}
              <strong className="text-muted-foreground">{library?.retrievalMode ?? 'keyword'}</strong>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form className="flex flex-wrap gap-3" onSubmit={handleSearch}>
              <input
                type="search"
                aria-label="Search knowledge library"
                required
                minLength={2}
                placeholder="Ask about Redis locks, indexing, project architecture, or concepts…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="min-w-[240px] flex-1 rounded-lg border border-border px-3 py-2 text-sm"
              />
              <select
                aria-label="Filter library by topic"
                value={topicFilter}
                onChange={(e) => setTopicFilter(e.target.value)}
                className="rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
              >
                <option value="">All topics</option>
                {(library?.topics ?? []).map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <Button
                type="submit"
                disabled={searchMutation.isPending || query.trim().length < 2}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {searchMutation.isPending ? <Spinner /> : <Search className="mr-1.5 h-4 w-4" />}
                Search sources
              </Button>
            </form>

            {banner && (
              <p
                role="status"
                className="rounded-lg border border-teal-500/30 bg-teal-500/10 px-3 py-2 text-xs text-teal-700 dark:text-teal-300"
              >
                {banner}
              </p>
            )}
            {errorMsg && (
              <p
                role="alert"
                className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                {errorMsg}
              </p>
            )}

            {searchResult && (
              <div className="space-y-3 border-t pt-4">
                <p className="text-xs font-medium text-muted-foreground">{searchResult.message}</p>
                {!searchResult.found ? (
                  <div className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
                    No indexed source matched "{searchResult.query}". Upload notes or add text below
                    to index relevant study material.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {searchResult.items.map((cit) => (
                      <div
                        key={cit.chunkId}
                        className="rounded-xl border border-border bg-primary/10 p-3.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-foreground">{cit.title}</span>
                            <Badge variant="outline">{cit.sourceType}</Badge>
                            <Badge variant="secondary">{cit.locationLabel}</Badge>
                            {cit.videoId && (
                              <Badge variant="outline">
                                <Clock className="mr-1 h-3 w-3" />
                                Video: {cit.videoId}
                              </Badge>
                            )}
                          </div>
                          <span className="font-medium text-primary">
                            Relevance {Math.round(cit.score * 100)}%
                          </span>
                        </div>
                        <p className="mt-2 whitespace-pre-line leading-relaxed text-muted-foreground">
                          {cit.excerpt}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </ToolDrawer>

      {/* Add Study Note & Upload File */}
      <ToolDrawer title="Add notes or upload documents">
        {' '}
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <FileText className="h-4 w-4 text-primary" />
                Add Private Study Note or Project Doc
              </CardTitle>
              <CardDescription>
                Saved with PRIVATE ownership and chunked automatically with overlap for accurate
                recall.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form className="space-y-3" onSubmit={handleAddNote}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Title</span>
                    <input
                      aria-label="Note title"
                      required
                      minLength={2}
                      maxLength={200}
                      placeholder="e.g. Redis Rate Limiting Notes"
                      id="library-note-title"
                      value={noteTitle}
                      onChange={(e) => setNoteTitle(e.target.value)}
                      className="w-full rounded-lg border border-border px-2.5 py-2 text-sm"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Topic</span>
                    <input
                      aria-label="Note topic"
                      maxLength={120}
                      value={noteTopic}
                      onChange={(e) => setNoteTopic(e.target.value)}
                      className="w-full rounded-lg border border-border px-2.5 py-2 text-sm"
                    />
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Source type</span>
                    <select
                      aria-label="Note source type"
                      value={noteType}
                      onChange={(e) => setNoteType(e.target.value as Exclude<KnowledgeSourceType, 'CODE'>)}
                      className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-sm"
                    >
                      <option value="NOTES">Interview notes</option>
                      <option value="MARKDOWN">Markdown notes</option>
                      <option value="PROJECT_DOC">Project architecture doc</option>
                      <option value="TRANSCRIPT">Authorized transcript</option>
                    </select>
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Video ID (optional)</span>
                    <input
                      aria-label="Optional video ID"
                      maxLength={120}
                      placeholder="e.g. lec-04"
                      value={noteVideoId}
                      onChange={(e) => setNoteVideoId(e.target.value)}
                      className="w-full rounded-lg border border-border px-2.5 py-2 text-sm"
                    />
                  </label>
                </div>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Content</span>
                  <textarea
                    aria-label="Study note content"
                    required
                    minLength={10}
                    rows={5}
                    placeholder="Paste technical notes, trade-offs, or markdown sections…"
                    value={noteContent}
                    onChange={(e) => setNoteContent(e.target.value)}
                    className="w-full rounded-lg border border-border p-2.5 text-sm"
                  />
                </label>

                <Button
                  type="submit"
                  disabled={addMutation.isPending}
                  className="bg-primary text-primary-foreground hover:bg-primary/90"
                >
                  {addMutation.isPending ? <Spinner /> : <BookOpen className="mr-1.5 h-4 w-4" />}
                  Index study note
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Upload className="h-4 w-4 text-teal-700 dark:text-teal-300" />
                Upload Document or Transcript
              </CardTitle>
              <CardDescription>
                Supports PDF, Markdown (.md), TXT, JSON transcripts, VTT, and SRT up to{' '}
                {library?.maxFileSizeMb ?? 4} MB.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form className="space-y-3" onSubmit={handleUploadSubmit}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Document title (optional)</span>
                    <input
                      aria-label="Upload title"
                      maxLength={200}
                      placeholder="Uses filename if blank"
                      value={uploadTitle}
                      onChange={(e) => setUploadTitle(e.target.value)}
                      className="w-full rounded-lg border border-border px-2.5 py-2 text-sm"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Topic</span>
                    <input
                      aria-label="Upload topic"
                      maxLength={120}
                      value={uploadTopic}
                      onChange={(e) => setUploadTopic(e.target.value)}
                      className="w-full rounded-lg border border-border px-2.5 py-2 text-sm"
                    />
                  </label>
                </div>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">Select file</span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    aria-label="Knowledge file input"
                    accept=".pdf,.md,.markdown,.txt,.json,.vtt,.srt"
                    className="block w-full rounded-lg border border-dashed border-border bg-muted/50 px-3 py-2 text-xs"
                  />
                </label>

                <Button type="submit" variant="outline" disabled={uploadMutation.isPending}>
                  {uploadMutation.isPending ? <Spinner /> : <Upload className="mr-1.5 h-4 w-4" />}
                  Upload & extract chunks
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>
      </ToolDrawer>

      {/* Document Management List */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base">Indexed Documents ({filteredDocs.length})</CardTitle>
            <CardDescription>
              Reindex, save for revision, or remove private resources.
            </CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            variant={savedOnly ? 'default' : 'outline'}
            onClick={() => setSavedOnly((v) => !v)}
          >
            <Bookmark className="mr-1.5 h-3.5 w-3.5" />
            Saved resources
          </Button>
        </CardHeader>
        <CardContent>
          {libLoading ? (
            <div role="status">
              <span className="sr-only">Loading library</span>
              <Skeleton aria-hidden="true" className="h-32 w-full" />
            </div>
          ) : libError ? (
            <ErrorState
              title="Could not load your library"
              retryLabel="Retry loading library"
              retrying={libFetching}
              onRetry={() => void refetchLib()}
            />
          ) : filteredDocs.length === 0 ? (
            <EmptyState
              title="No learning documents indexed yet. Add study notes or upload a PDF/transcript above."
              action={
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => document.getElementById('library-note-title')?.focus()}
                >
                  Write a study note
                </Button>
              }
            />
          ) : (
            <div className="space-y-2.5">
              {filteredDocs.map((doc) => (
                <div
                  key={doc.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-3.5 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-foreground">{doc.title}</span>
                      <Badge variant="outline">{doc.sourceType}</Badge>
                      <Badge variant="secondary">{doc.topic}</Badge>
                      <Badge variant="outline" className="gap-1">
                        {doc.visibility === 'ADMIN_APPROVED_SHARED' ? (
                          <>
                            <ShieldCheck className="h-3 w-3 text-teal-700 dark:text-teal-300" />
                            Shared
                          </>
                        ) : (
                          <>
                            <Lock className="h-3 w-3 text-muted-foreground" />
                            Private
                          </>
                        )}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">
                      {doc.chunkCount} chunks · v{doc.contentVersion}
                      {doc.originalFileName ? ` · ${doc.originalFileName}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant={doc.isSaved ? 'default' : 'outline'}
                      disabled={saveMutation.isPending}
                      onClick={() =>
                        void saveMutation.mutateAsync({
                          documentId: doc.id,
                          save: !doc.isSaved,
                        })
                      }
                    >
                      <Bookmark className="mr-1 h-3.5 w-3.5" />
                      {doc.isSaved ? 'Saved' : 'Save'}
                    </Button>
                    {doc.isOwner && (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={reindexMutation.isPending}
                          onClick={() => void reindexMutation.mutateAsync(doc.id)}
                        >
                          <RefreshCw className="mr-1 h-3.5 w-3.5" />
                          Reindex
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-destructive hover:bg-destructive/10"
                          disabled={deleteMutation.isPending}
                          onClick={() => void deleteMutation.mutateAsync(doc.id)}
                        >
                          <Trash2 className="mr-1 h-3.5 w-3.5" />
                          Delete
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
