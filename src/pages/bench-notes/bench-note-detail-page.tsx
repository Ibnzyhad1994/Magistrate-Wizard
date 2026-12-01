import { useEffect, useId, useRef, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { Trash2, FileDown } from "lucide-react";
import type { JSONContent } from "@tiptap/react";
import { Badge } from "@/components/ui/badge";
import { statusBadgeVariant } from "@/components/common/status-badge-variant";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { PageError, PageNotFound } from "@/components/browse/page-error";
import { isNotFoundError, recordIdOrUndefined } from "@/lib/record-id";
import { RichTextEditorLazy as RichTextEditor } from "@/components/common/rich-text-editor-lazy";
import { QuickCodeInsert } from "@/components/quick-codes/quick-code-insert";
import { BookmarkToggle } from "@/components/common/bookmark-toggle";
import { SaveIndicator } from "@/components/common/save-indicator";
import {
  useBenchNote,
  useDeleteBenchNote,
  useUpdateBenchNoteContent,
  useUpdateBenchNoteFields,
} from "@/hooks/bench-notes/use-bench-notes";
import { useBenchNoteParent } from "@/hooks/bench-notes/use-bench-note-parent";
import { ROUTES } from "@/routes/paths";
import { formatDateTime, getErrorMessage, toTitleCase } from "@/lib/utils";
import { toast } from "sonner";
import { useBackNav } from "@/hooks/use-back-nav";
import { usePageTitle } from "@/hooks/use-page-title";
import { Billboard } from "@/components/browse";

/** How long to wait after the last keystroke before persisting content. */
const AUTOSAVE_DEBOUNCE_MS = 1200;

type SaveState = "idle" | "saving" | "saved" | "error";

const PARENT_TYPE_LABELS: Record<string, string> = {
  docket_matter: "Docket Matter",
  judgment: "Judgment",
  case_law: "Case Law",
  statute: "Legislation",
  statute_provision: "Legislation Provision",
};

export default function BenchNoteDetailPage() {
  const { id: idParam } = useParams<{ id: string }>();
  const id = recordIdOrUndefined(idParam);
  const navigate = useNavigate();
  const back = useBackNav(ROUTES.benchNotes, "Back to Bench Notes");
  const { data: note, isPending, isError, error, refetch } = useBenchNote(id);
  usePageTitle(note?.title ?? null);
  const deleteBenchNote = useDeleteBenchNote();
  const updateFields = useUpdateBenchNoteFields(id ?? "");
  const updateContent = useUpdateBenchNoteContent(id ?? "");
  const { data: parent, isPending: parentPending } = useBenchNoteParent(
    note?.entity_type,
    note?.entity_id,
  );

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [title, setTitle] = useState("");
  const titleId = useId();
  const statusId = useId();
  const [saveState, setSaveState] = useState<SaveState>("idle");

  // Real debounced autosave (this previously required an explicit "Save
  // content" click despite looking like autosave elsewhere in the app —
  // see Part E investigation notes). `latestContent` always holds the
  // most recent editor output; `debounceTimer` fires `persist()` once
  // typing pauses. A ref (not state) so rapid keystrokes don't cause
  // re-renders or race against the debounce timer's own closure.
  const latestContent = useRef<{ json: JSONContent; text: string } | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function persist() {
    const pending = latestContent.current;
    if (!pending) return;
    setSaveState("saving");
    updateContent.mutate(
      { content: pending.json, content_text: pending.text },
      {
        onSuccess: () => setSaveState("saved"),
        onError: () => setSaveState("error"),
      },
    );
  }

  function handleEditorChange(json: JSONContent, text: string) {
    latestContent.current = { json, text };
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(persist, AUTOSAVE_DEBOUNCE_MS);
  }

  // Intentionally re-syncs only when switching to a different note (by id),
  // not on every background refetch of the same note — otherwise an
  // in-flight refetch could stomp the title the user is actively editing.
  useEffect(() => {
    if (note) setTitle(note.title);
    setSaveState("idle");
    latestContent.current = null;
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note?.id]);

  // Flush a pending debounce on unmount so navigating away right after
  // typing doesn't silently drop the last few hundred milliseconds of
  // edits — fire the save immediately instead of waiting out the timer.
  useEffect(() => {
    return () => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
        if (latestContent.current) persist();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const notFound = (
    <PageNotFound message="This note doesn't exist, or you don't have access to it." back={back} />
  );
  if (!id) return notFound;
  if (isPending) {
    return (
      <div className="browse-gutter space-y-4 pt-24">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (isError) {
    if (isNotFoundError(error)) return notFound;
    return <PageError error={error} onRetry={() => void refetch()} />;
  }
  if (!note) return notFound;

  return (
    <>
      <Billboard
        variant="detail"
        eyebrow={PARENT_TYPE_LABELS[note.entity_type] ?? note.entity_type}
        title={note.title}
        description={
          parentPending
            ? "Loading related record…"
            : parent
              ? [parent.label, parent.subtitle].filter(Boolean).join(" · ")
              : `Parent unavailable (${PARENT_TYPE_LABELS[note.entity_type] ?? note.entity_type})`
        }
        badges={[toTitleCase(note.status)]}
        tone="note"
        primaryAction={{ label: back.label, onClick: () => navigate(back.to) }}
        secondaryAction={
          parent ? { label: "Open related", onClick: () => navigate(parent.href) } : undefined
        }
      />
      <div className="browse-gutter relative z-10 -mt-6 space-y-4 pb-20">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant={statusBadgeVariant(note.status)}>{toTitleCase(note.status)}</Badge>
          <BookmarkToggle entityType="bench_note" entityId={note.id} />
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              try {
                // jsPDF loads on the first export, not with the note.
                const { generateBenchNotePdf, benchNotePdfFileName } =
                  await import("@/lib/export/bench-note-pdf");
                const doc = generateBenchNotePdf({
                  title: note.title,
                  parentLabel: parent
                    ? [parent.label, parent.subtitle].filter(Boolean).join(" · ")
                    : (PARENT_TYPE_LABELS[note.entity_type] ?? note.entity_type),
                  status: note.status,
                  contentText: note.content_text,
                  generatedAtLabel: formatDateTime(new Date()),
                });
                doc.save(benchNotePdfFileName(note.title));
              } catch (err) {
                toast.error(getErrorMessage(err));
              }
            }}
          >
            <FileDown className="h-4 w-4" />
            Export PDF
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 p-3">
          <Button
            size="sm"
            variant="outline"
            className="text-destructive-text hover:text-destructive-text"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 className="h-4 w-4" />
            Delete
          </Button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor={titleId} className="text-sm font-medium text-foreground">
                  Title
                </label>
                <div className="flex gap-2">
                  <Input id={titleId} value={title} onChange={(e) => setTitle(e.target.value)} />
                  {title !== note.title && title.trim() && (
                    <Button
                      size="sm"
                      disabled={updateFields.isPending}
                      onClick={() => updateFields.mutate({ title: title.trim() })}
                    >
                      Save
                    </Button>
                  )}
                </div>
              </div>
              <div className="space-y-1.5">
                <label htmlFor={statusId} className="text-sm font-medium text-foreground">
                  Status
                </label>
                <Select
                  id={statusId}
                  value={note.status}
                  onChange={(e) =>
                    updateFields.mutate({ status: e.target.value as "draft" | "published" })
                  }
                  disabled={updateFields.isPending}
                >
                  <option value="draft">Draft</option>
                  <option value="published">Published</option>
                </Select>
              </div>
            </div>
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <Checkbox
                checked={note.is_private}
                onCheckedChange={(checked) => updateFields.mutate({ is_private: checked })}
                disabled={updateFields.isPending}
              />
              <span>
                <span className="font-medium text-foreground">Mark as private</span>
                <br />
                <span className="text-muted-foreground">
                  Bench notes are always private to you. No one else can see them.
                </span>
              </span>
            </label>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Content</CardTitle>
            <SaveIndicator state={saveState} onRetry={persist} />
          </CardHeader>
          <CardContent>
            <RichTextEditor
              key={note.id}
              content={(note.content as JSONContent | null) ?? null}
              placeholder="Write your note…"
              ariaLabel="Bench note content"
              onChange={handleEditorChange}
              toolbarExtra={({ insertText }) => <QuickCodeInsert onInsert={insertText} />}
            />
          </CardContent>
        </Card>

        <AlertDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title="Delete this Bench Note?"
          description="This permanently deletes the note. This cannot be undone."
          confirmLabel="Delete"
          isConfirming={deleteBenchNote.isPending}
          onConfirm={() =>
            deleteBenchNote.mutate(note.id, { onSuccess: () => navigate(ROUTES.benchNotes) })
          }
        />
      </div>
    </>
  );
}
