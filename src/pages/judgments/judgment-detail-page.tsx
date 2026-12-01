import { useEffect, useId, useState } from "react";
import { Link, useParams, useNavigate } from "react-router-dom";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import {
  Lock,
  LockOpen,
  Trash2,
  CheckCircle2,
  Sparkles,
  Pencil,
  FileDown,
  StickyNote,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { statusBadgeVariant } from "@/components/common/status-badge-variant";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Skeleton } from "@/components/ui/skeleton";
import { PageError, PageNotFound } from "@/components/browse/page-error";
import { isNotFoundError, recordIdOrUndefined } from "@/lib/record-id";
import { EmptyState } from "@/components/common/empty-state";
import { LoadingSpinner } from "@/components/common/loading-spinner";
import { RichTextEditorLazy as RichTextEditor } from "@/components/common/rich-text-editor-lazy";
import { QuickCodeInsert } from "@/components/quick-codes/quick-code-insert";
import { DocumentsPanel } from "@/components/common/documents-panel";
import { BookmarkToggle } from "@/components/common/bookmark-toggle";
import { CreateBenchNoteDialog } from "@/components/bench-notes/create-bench-note-dialog";
import { TagInput } from "@/components/common/tag-input";
import { DateOnlyInput } from "@/components/common/date-only-input";
import { CategoryField } from "@/components/legal-library/taxonomy-fields";
import {
  useDeleteJudgment,
  useFinalizeJudgment,
  useJudgment,
  useSetJudgmentCategory,
  useSetJudgmentDiscoverable,
  useUnlockJudgment,
  useUpdateJudgmentFields,
} from "@/hooks/judgments/use-judgments";
import { useJudgmentDraft } from "@/hooks/judgments/use-judgment-draft";
import {
  useAddJudgmentTag,
  useJudgmentTags,
  useRemoveJudgmentTag,
} from "@/hooks/judgments/use-judgment-tags";
import {
  useJudgmentDocketMatters,
  useJudgmentQuickCodes,
} from "@/hooks/judgments/use-judgment-links";
import { useLegalCaseCategories } from "@/hooks/legal-library/use-legal-taxonomy";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import { SaveState } from "@/components/common/save-state";
import { useDocuments, downloadDocumentAsFile } from "@/hooks/use-documents";
import { ingestDocument } from "@/lib/ingest-document";
import { proposeTagsScored } from "@/lib/legal-extraction";
import { suggestCategoryFromTopics } from "@/lib/legal-taxonomy";
import { judgmentFieldsSchema, type JudgmentFieldsFormValues } from "@/lib/validations/judgment";
import { formatDate, formatDateTime, getErrorMessage, toTitleCase } from "@/lib/utils";
import { NOT_SET } from "@/lib/empty-display";
import { ROUTES } from "@/routes/paths";
import { useBackNav } from "@/hooks/use-back-nav";
import { usePageTitle } from "@/hooks/use-page-title";
import { Billboard } from "@/components/browse";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { SharingPanel } from "@/components/sharing/sharing-panel";
import { JudgmentVersionHistory } from "@/pages/judgments/judgment-version-history";

/**
 * Runs the same deterministic extraction + tag-proposal pipeline the
 * admin Legal Library ingestion already uses (`ingestDocument`,
 * `proposeTagsScored` — see src/lib/legal-extraction.ts) over one
 * Judgment document, then automatically applies the result: every
 * medium/high-confidence proposed tag not already on this judgment (never
 * "low" confidence — those are noisy single-word matches, left for the
 * magistrate to add by hand if they judge it relevant), and, only when no
 * Category is set yet, the best-mapped `legal_case_categories` suggestion
 * (`suggestCategoryFromTopics`) — an existing Category is never
 * overwritten. `judgment_tags` is owner-writable with no admin gate
 * (0028), so this runs entirely as the signed-in owner, no elevated path
 * needed. Used both automatically right after a new upload and on demand
 * for a document already attached before this feature existed.
 */
function useAutoClassifyJudgment(judgmentId: string, currentCategoryId: string | null) {
  const addTag = useAddJudgmentTag(judgmentId);
  const setCategory = useSetJudgmentCategory(judgmentId);
  const { data: categories } = useLegalCaseCategories();
  const { data: existingTags } = useJudgmentTags(judgmentId);
  const [isRunning, setIsRunning] = useState(false);

  async function run(file: File) {
    setIsRunning(true);
    try {
      const envelope = await ingestDocument(file);
      if (!envelope.text?.trim()) {
        toast.message(
          "Couldn't read this document to suggest tags. Paste the text into Content, or add tags yourself.",
        );
        return;
      }
      const proposals = proposeTagsScored(envelope.text);
      const existingNames = new Set((existingTags ?? []).map((t) => t.tag_name.toLowerCase()));
      const newTags = proposals.filter(
        (p) => p.confidence !== "low" && !existingNames.has(p.name.toLowerCase()),
      );
      for (const t of newTags) {
        await addTag.mutateAsync(t.name);
      }

      let categoryName: string | null = null;
      if (!currentCategoryId) {
        const suggested = suggestCategoryFromTopics(proposals);
        const match = suggested ? (categories ?? []).find((c) => c.name === suggested) : null;
        if (match) {
          await setCategory.mutateAsync(match.id);
          categoryName = match.name;
        }
      }

      if (newTags.length === 0 && !categoryName) {
        toast.message("No tags or category found. Add them yourself if needed.");
      } else {
        toast.success(
          [
            newTags.length > 0
              ? `${newTags.length} tag${newTags.length === 1 ? "" : "s"} added`
              : null,
            categoryName ? `category set to "${categoryName}"` : null,
          ]
            .filter(Boolean)
            .join(", ") + " from the document.",
        );
      }
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setIsRunning(false);
    }
  }

  return { run, isRunning };
}

export default function JudgmentDetailPage() {
  const { id: idParam } = useParams<{ id: string }>();
  const id = recordIdOrUndefined(idParam);
  const navigate = useNavigate();
  const back = useBackNav(ROUTES.judgments, "Back to Judgments");
  const { data: judgment, isPending, isError, error, refetch } = useJudgment(id);
  usePageTitle(judgment?.title ?? null);
  const { user } = useAuth();
  const { data: categories } = useLegalCaseCategories();
  // Both called unconditionally, before the early returns below, so this
  // component's hook-call sequence never changes across renders —
  // `judgment` may still be undefined on the first render. `documents`
  // backs the "Generate from document" manual trigger (an already-
  // attached document, from before this feature existed).
  const autoClassify = useAutoClassifyJudgment(id ?? "", judgment?.category_id ?? null);
  const { data: documents } = useDocuments("judgment", id);
  const [contentDirty, setContentDirty] = useState(false);
  const [fieldsDirty, setFieldsDirty] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);

  async function runFromLatestDocument() {
    const latest = (documents ?? [])[0];
    if (!latest) {
      toast.message("No document attached yet. Upload one first, on the Documents tab.");
      return;
    }
    try {
      const file = await downloadDocumentAsFile(latest.id);
      await autoClassify.run(file);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  }

  const notFound = (
    <PageNotFound
      message="This judgment doesn't exist, or you don't have access to it."
      back={back}
    />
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
  if (!judgment) return notFound;

  const isDraft = judgment.status === "draft";
  const isOwner = judgment.owner_id === user?.id;
  // Visibility is owner-or-discoverable (0045 governs field mutability,
  // not visibility), so a non-owner can be reading a draft. RLS already
  // refuses their writes; the page must not LOOK editable to them either,
  // and lifecycle controls (finalise / unlock / delete / discoverable) are
  // the owner's alone -- no admin bypass on judgments.
  const canEdit = isDraft && isOwner;
  const categoryName = (categories ?? []).find((c) => c.id === judgment.category_id)?.name;

  const handleExportPdf = async () => {
    // jsPDF loads on the first export, not with the judgment.
    const { generateJudgmentPdf, judgmentPdfFileName } = await import("@/lib/export/judgment-pdf");
    const doc = generateJudgmentPdf({
      title: judgment.title,
      caseNumber: judgment.case_number,
      citation: judgment.citation,
      courtName: judgment.court_name,
      judgmentDate: judgment.judgment_date,
      status: judgment.status,
      contentText: judgment.content_text,
      generatedAtLabel: formatDateTime(new Date().toISOString()),
    });
    doc.save(judgmentPdfFileName(judgment.title));
  };

  return (
    <>
      <Billboard
        variant="detail"
        identifier={judgment.case_number ?? undefined}
        title={judgment.title}
        description={
          [
            judgment.citation,
            !isDraft && judgment.finalized_at
              ? `Finalised ${formatDateTime(judgment.finalized_at)}`
              : null,
          ]
            .filter(Boolean)
            .join(" · ") || undefined
        }
        badges={[toTitleCase(judgment.status)]}
        tone="judgment"
        primaryAction={{ label: back.label, onClick: () => navigate(back.to) }}
      />
      <div className="browse-gutter relative z-10 -mt-6 space-y-4 pb-20">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant={statusBadgeVariant(judgment.status)}>
            {toTitleCase(judgment.status)}
          </Badge>
          {categoryName && <Badge variant="outline">{categoryName}</Badge>}
          <BookmarkToggle entityType="judgment" entityId={judgment.id} />
          <Button size="sm" variant="outline" onClick={() => setNoteOpen(true)}>
            <StickyNote className="h-4 w-4" />
            New bench note
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => handleExportPdf().catch((err) => toast.error(getErrorMessage(err)))}
          >
            <FileDown className="h-4 w-4" />
            Export PDF
          </Button>
        </div>

        {isOwner ? (
          <LifecycleBar judgment={judgment} contentDirty={contentDirty} fieldsDirty={fieldsDirty} />
        ) : (
          <p className="rounded-md border border-hairline bg-surface-1 px-3 py-2 text-xs text-muted-foreground hc:border-border">
            {isDraft
              ? "Another magistrate's draft, shared for you to read. Only they can edit, finalise or delete it."
              : "Read-only: this judgment belongs to another magistrate."}
          </p>
        )}

        <ContentCard
          key={`${judgment.id}-${judgment.updated_at}`}
          judgment={judgment}
          isDraft={canEdit}
          onDirtyChange={setContentDirty}
        />

        <div className="grid gap-4 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <FieldsCard judgment={judgment} isDraft={canEdit} onDirtyChange={setFieldsDirty} />
          </div>
          <div className="space-y-3">
            {isOwner && <DiscoverabilityCard judgment={judgment} />}
            <ClassificationCard
              judgmentId={judgment.id}
              categoryId={judgment.category_id}
              onGenerateFromDocument={() => void runFromLatestDocument()}
              isGenerating={autoClassify.isRunning}
            />
          </div>
        </div>

        {isOwner && <JudgmentVersionHistory judgmentId={judgment.id} status={judgment.status} />}

        <Tabs defaultValue="links">
          <TabsList>
            <TabsTrigger value="links">Links</TabsTrigger>
            <TabsTrigger value="documents">Documents</TabsTrigger>
            {isOwner && <TabsTrigger value="sharing">Sharing</TabsTrigger>}
          </TabsList>
          <TabsContent value="links">
            <LinksPanel judgmentId={judgment.id} />
          </TabsContent>
          <TabsContent value="documents">
            <DocumentsPanel
              entityType="judgment"
              entityId={judgment.id}
              onUploaded={(file) => void autoClassify.run(file)}
            />
          </TabsContent>
          {isOwner && (
            <TabsContent value="sharing">
              <SharingPanel itemType="judgment" itemId={judgment.id} canManage />
            </TabsContent>
          )}
        </Tabs>
      </div>

      <CreateBenchNoteDialog
        open={noteOpen}
        onOpenChange={setNoteOpen}
        defaultParent={{ entityType: "judgment", entityId: judgment.id, label: judgment.title }}
      />
    </>
  );
}

function LifecycleBar({
  judgment,
  contentDirty,
  fieldsDirty,
}: {
  judgment: { id: string; status: string };
  /** True while the Content editor below has unsaved text — see ContentCard's doc comment for why this is lifted up here. */
  contentDirty: boolean;
  /** True while the Details form has unsaved edits; finalising would replace them with the saved values. */
  fieldsDirty: boolean;
}) {
  const navigate = useNavigate();
  const finalize = useFinalizeJudgment(judgment.id);
  const unlock = useUnlockJudgment(judgment.id);
  const del = useDeleteJudgment();
  const [confirmFinalize, setConfirmFinalize] = useState(false);
  const [confirmUnlock, setConfirmUnlock] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isDraft = judgment.status === "draft";

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-background/85 p-3 shadow-elevation-2 backdrop-blur-md hc:border-border hc:bg-background md:sticky md:top-[calc(68px+env(safe-area-inset-top)+var(--offline-banner-h))] md:z-20">
      {isDraft ? (
        <>
          <Button
            size="sm"
            disabled={contentDirty || fieldsDirty}
            onClick={() => setConfirmFinalize(true)}
            title={
              contentDirty
                ? "Save your content first. See the Content card below."
                : fieldsDirty
                  ? "Save your details first. See the Details card below."
                  : undefined
            }
          >
            <Lock className="h-4 w-4" />
            Finalise
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="text-destructive-text hover:text-destructive-text"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 className="h-4 w-4" />
            Delete draft
          </Button>
          <p className="text-xs text-muted-foreground">
            {contentDirty
              ? 'You have unsaved changes. Click "Save content" before finalising, or they\'ll be lost.'
              : fieldsDirty
                ? 'You have unsaved details. Click "Save details" before finalising, or they\'ll be lost.'
                : "Draft: you can edit everything. Finalising locks the main fields."}
          </p>
        </>
      ) : (
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setConfirmUnlock(true)}
            disabled={unlock.isPending}
          >
            {unlock.isPending ? <LoadingSpinner size={14} /> : <LockOpen className="h-4 w-4" />}
            Unlock
          </Button>
          <p className="text-xs text-muted-foreground">
            Final: the main fields are locked. Unlock to make corrections, then finalise again.
          </p>
        </>
      )}

      <AlertDialog
        open={confirmFinalize}
        onOpenChange={setConfirmFinalize}
        title="Finalise this judgment?"
        description="The title, case number, court, date, citation and content will be locked. You can unlock it later to correct them."
        confirmLabel="Finalise"
        confirmVariant="default"
        isConfirming={finalize.isPending}
        onConfirm={() => finalize.mutate(undefined, { onSuccess: () => setConfirmFinalize(false) })}
      />
      <AlertDialog
        open={confirmUnlock}
        onOpenChange={setConfirmUnlock}
        title="Unlock this judgment?"
        description="It goes back to a draft you can edit, and no longer shows as final to others. A new version is saved when you finalise again."
        confirmLabel="Unlock"
        confirmVariant="default"
        isConfirming={unlock.isPending}
        onConfirm={() => unlock.mutate(undefined, { onSuccess: () => setConfirmUnlock(false) })}
      />
      <AlertDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this draft?"
        description="This permanently deletes the draft judgment. This cannot be undone."
        confirmLabel="Delete"
        isConfirming={del.isPending}
        onConfirm={() =>
          del.mutate(judgment.id, {
            onSuccess: () => navigate(ROUTES.judgments),
          })
        }
      />
    </div>
  );
}

function FieldsCard({
  judgment,
  isDraft,
  onDirtyChange,
}: {
  judgment: {
    id: string;
    title: string;
    case_number: string | null;
    court_name: string | null;
    judgment_date: string | null;
    citation: string | null;
  };
  isDraft: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const updateFields = useUpdateJudgmentFields(judgment.id);
  const form = useForm<JudgmentFieldsFormValues>({
    resolver: zodResolver(judgmentFieldsSchema),
    values: {
      title: judgment.title,
      case_number: judgment.case_number ?? "",
      court_name: judgment.court_name ?? "",
      judgment_date: judgment.judgment_date ?? "",
      citation: judgment.citation ?? "",
    },
    // `values` re-syncs this form to the server on every refetch — and
    // this page has several sibling actions (finalize, unlock, category
    // change) that refetch the same judgment. Without keepDirtyValues, a
    // field the magistrate is mid-edit on gets silently overwritten by
    // whatever unrelated action just refreshed the data.
    resetOptions: { keepDirtyValues: true },
  });
  const fieldsDirty = isDraft && form.formState.isDirty;

  useEffect(() => {
    onDirtyChange(fieldsDirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onDirtyChange is a stable setState from the parent
  }, [fieldsDirty]);

  async function onSubmit(values: JudgmentFieldsFormValues) {
    try {
      await updateFields.mutateAsync({
        title: values.title,
        case_number: values.case_number || null,
        court_name: values.court_name || null,
        judgment_date: values.judgment_date || null,
        citation: values.citation || null,
      });
    } catch {
      // Surfaced globally via the mutation cache toast subscriber.
    }
  }

  // Final: a genuine plain-text read view, not a form of disabled input
  // boxes — a disabled <Input> still LOOKS like an edit form at a glance.
  // Matches the Case Law canonical detail page's same fix: viewing a
  // locked record should never look like you've landed in an editor.
  // "Unlock" (LifecycleBar, above) is the deliberate action that reopens
  // this exact form for editing — mirroring Case Law's admin "Edit"
  // button reopening the record for review.
  if (!isDraft) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>
            <span className="font-medium text-foreground">Case number: </span>
            <span className="identifier text-muted-foreground">
              {judgment.case_number || NOT_SET}
            </span>
          </p>
          <p>
            <span className="font-medium text-foreground">Court: </span>
            <span className="text-muted-foreground">{judgment.court_name || NOT_SET}</span>
          </p>
          <p>
            <span className="font-medium text-foreground">Judgment date: </span>
            <span className="text-muted-foreground">
              {judgment.judgment_date ? formatDate(judgment.judgment_date) : NOT_SET}
            </span>
          </p>
          <p>
            <span className="font-medium text-foreground">Citation: </span>
            <span className="identifier text-muted-foreground">{judgment.citation || NOT_SET}</span>
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle>Details</CardTitle>
        {/* This card commits on an explicit Save, while Classification
            and the discoverable toggle on the same screen commit
            instantly — say which this one is rather than leaving it to
            be remembered. */}
        <SaveState isDirty={form.formState.isDirty} isSaving={updateFields.isPending} />
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="title"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Title</FormLabel>
                  <FormControl>
                    <Input {...field} disabled={!isDraft} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="case_number"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Case number</FormLabel>
                    <FormControl>
                      <Input {...field} disabled={!isDraft} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="judgment_date"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Judgment date</FormLabel>
                    <FormControl>
                      <DateOnlyInput
                        value={field.value ?? ""}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        disabled={!isDraft}
                        aria-label="Judgment date"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="court_name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Court name</FormLabel>
                    <FormControl>
                      <Input {...field} disabled={!isDraft} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="citation"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Citation</FormLabel>
                    <FormControl>
                      <Input {...field} disabled={!isDraft} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            {isDraft && (
              <div className="flex justify-end">
                <Button type="submit" size="sm" disabled={updateFields.isPending}>
                  {updateFields.isPending && <LoadingSpinner className="text-current" size={14} />}
                  Save details
                </Button>
              </div>
            )}
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}

function DiscoverabilityCard({
  judgment,
}: {
  judgment: { id: string; is_discoverable: boolean; status: string };
}) {
  const setDiscoverable = useSetJudgmentDiscoverable(judgment.id);
  const [pending, setPending] = useState<boolean | null>(null);
  const checkboxId = useId();
  const isDraft = judgment.status === "draft";
  return (
    <Card>
      <CardContent className="p-3">
        <label
          htmlFor={checkboxId}
          className="flex min-h-11 cursor-pointer items-center gap-2 text-sm lg:min-h-0"
        >
          <Checkbox
            id={checkboxId}
            checked={judgment.is_discoverable}
            onCheckedChange={(checked) => setPending(checked === true)}
            disabled={setDiscoverable.isPending}
          />
          <span className="text-foreground">Discoverable to other magistrates</span>
        </label>
        <p className="mt-1.5 text-xs text-muted-foreground">
          {judgment.is_discoverable
            ? "Every magistrate can find and read this judgment, including in search."
            : "Only you and the people you share it with can see it."}
        </p>
      </CardContent>
      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => !open && setPending(null)}
        title={
          pending ? "Make this judgment discoverable?" : "Stop others discovering this judgment?"
        }
        confirmLabel={pending ? "Make discoverable" : "Make private"}
        confirmVariant="default"
        isConfirming={setDiscoverable.isPending}
        description={
          pending
            ? isDraft
              ? "This is still a draft. Every magistrate will be able to read it, including in search. Consider finalising it first."
              : "Every magistrate will be able to read it, including in search."
            : "Other magistrates won't see it any more. Existing shares stay; revoke them on the Sharing tab."
        }
        onConfirm={() => {
          if (pending === null) return;
          setDiscoverable.mutate(pending, { onSuccess: () => setPending(null) });
        }}
      />
    </Card>
  );
}

/**
 * Category + Tags together — "what offence/matter does this judgment
 * concern," at a glance. Both are independent of draft/final status
 * (0075/0028 — neither is one of the seven substantive fields
 * protect_judgment_lifecycle() locks), so this stays editable even on a
 * finalized judgment. "Generate from document" re-runs the same automatic
 * extraction+proposal that now also runs right after every new upload —
 * exposed here too so it can be used on a document that was attached
 * before this feature existed.
 */
function ClassificationCard({
  judgmentId,
  categoryId,
  onGenerateFromDocument,
  isGenerating,
}: {
  judgmentId: string;
  categoryId: string | null;
  onGenerateFromDocument: () => void;
  isGenerating: boolean;
}) {
  const tagsInputId = useId();
  const { data } = useJudgmentTags(judgmentId);
  const addTag = useAddJudgmentTag(judgmentId);
  const removeTag = useRemoveJudgmentTag(judgmentId);
  const setCategory = useSetJudgmentCategory(judgmentId);
  const { data: categories } = useLegalCaseCategories();
  const [value, setValue] = useState("");
  // Defaults to a plain read view, same as Case Law's canonical detail
  // page — Category/Tags are DB-writable regardless of draft/final
  // status (0075/0028), but that must never mean the card LOOKS like an
  // active edit form the moment you open the judgment. An explicit click
  // reveals the editable controls, mirroring the "Edit" action Case Law
  // uses, just as a local toggle here since there's no separate review
  // surface for a magistrate's own Judgment the way there is for shared
  // Case Law.
  const [isEditing, setIsEditing] = useState(false);
  const categoryName = (categories ?? []).find((c) => c.id === categoryId)?.name;

  if (!isEditing) {
    return (
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardTitle>Classification</CardTitle>
          <Button type="button" size="sm" variant="ghost" onClick={() => setIsEditing(true)}>
            <Pencil className="h-3.5 w-3.5" />
            Edit
          </Button>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>
            <span className="font-medium text-foreground">Category: </span>
            <span className="text-muted-foreground">{categoryName || NOT_SET}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            {data?.map((tag) => (
              <Badge key={tag.id} variant="secondary">
                {tag.tag_name}
              </Badge>
            ))}
            {data?.length === 0 && <p className="text-sm text-muted-foreground">No tags yet.</p>}
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle>Classification</CardTitle>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isGenerating}
            onClick={onGenerateFromDocument}
          >
            {isGenerating ? <LoadingSpinner size={14} /> : <Sparkles className="h-3.5 w-3.5" />}
            Generate from document
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setIsEditing(false)}>
            Done
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <CategoryField
          value={categoryId}
          onChange={(id) => setCategory.mutate(id)}
          categories={categories ?? []}
          hint="What offence/matter this judgment concerns."
        />
        <div className="space-y-2">
          <label htmlFor={tagsInputId} className="block text-xs font-medium text-muted-foreground">
            Tags
          </label>
          <div className="flex gap-2">
            <TagInput
              id={tagsInputId}
              value={value}
              onChange={setValue}
              onSubmit={() => {
                if (value.trim()) {
                  addTag.mutate(value.trim(), { onSuccess: () => setValue("") });
                }
              }}
              disabled={addTag.isPending}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            {data?.map((tag) => (
              <Badge key={tag.id} variant="secondary" className="gap-1 py-1 pl-2.5 pr-1">
                {tag.tag_name}
                <button
                  type="button"
                  onClick={() => removeTag.mutate(tag.id)}
                  className="rounded-full p-0.5 hover:bg-background/60"
                  aria-label={`Remove tag ${tag.tag_name}`}
                >
                  ×
                </button>
              </Badge>
            ))}
            {data?.length === 0 && <p className="text-sm text-muted-foreground">No tags yet.</p>}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Content is the ONE thing on this page that must never silently vanish.
 * `dirty` is reported up to the parent (`onDirtyChange`) so `LifecycleBar`
 * — a completely separate sibling component that previously had no idea
 * this editor had unsaved text — can refuse to Finalize while there's
 * anything unsaved, instead of the two acting independently and Finalize
 * discarding it without warning (the exact bug that lost a real,
 * already-typed judgment: typing was never sent to the server at all,
 * confirmed via audit_log showing content_text empty since the row's very
 * first insert — there was nothing to silently overwrite, it just never
 * left the browser). Leaving the page mid-edit must warn too — that is
 * useUnsavedChangesGuard below, which covers the native
 * refresh/tab-close route AND in-app navigation. The latter was the
 * remaining hole: beforeunload never fires for a React Router
 * navigation, so clicking any nav item discarded the draft in silence.
 */
function ContentCard({
  judgment,
  isDraft,
  onDirtyChange,
}: {
  judgment: { id: string; content: unknown; content_text: string | null; updated_at: string };
  isDraft: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  // Text is kept on this device as it is typed, and a Save made offline
  // syncs on reconnect. See src/lib/offline/judgment-drafts.ts.
  const draft = useJudgmentDraft(judgment, isDraft);
  const { dirty } = draft;

  useEffect(() => {
    onDirtyChange(dirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onDirtyChange is a stable setState wrapper from the parent, not a reactive dependency
  }, [dirty]);

  // Covers BOTH exit routes. Leaving no longer loses the text when it is
  // kept on the device, but it is still not saved, so still ask. A queued
  // save needs no warning: it syncs on its own.
  useUnsavedChangesGuard(
    dirty && !draft.queued,
    draft.kept === "device"
      ? "Your text is kept on this device but not saved yet. Leave anyway?"
      : "This judgment has unsaved content. Leave the page and discard it?",
  );

  const notice = draft.notice;

  return (
    <Card>
      {/* 16px sides on phones leave the reading column about 42 characters
          wide at 390px; the desktop measure is set by max-w-measure. */}
      <CardHeader className="flex flex-row items-center justify-between gap-2 px-4 sm:px-6">
        <CardTitle>Content</CardTitle>
        {isDraft && (
          <div className="flex items-center gap-2">
            {/* Was a bespoke "Unsaved changes" line here; now the shared
                indicator, so this card and Details read identically and
                a completed save is confirmed rather than just going
                quiet. */}
            <SaveState
              isDirty={dirty}
              isSaving={draft.isSaving}
              pendingLabel={draft.queued ? "Saved on this device" : undefined}
            />
            {dirty && !draft.locked && (
              <Button size="sm" disabled={draft.isSaving} onClick={() => void draft.save()}>
                {draft.isSaving && <LoadingSpinner className="text-current" size={14} />}
                <CheckCircle2 className="h-4 w-4" />
                Save content
              </Button>
            )}
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-3 px-4 sm:px-6">
        {notice && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline bg-surface-1 px-3 py-2 text-sm hc:border-border"
          >
            <p className="min-w-0">
              {notice.kind === "restored" &&
                `Restored text you wrote on this device ${formatDateTime(notice.editedAt)}. It is not saved yet.`}
              {notice.kind === "changed" &&
                `${notice.message} This is your version. Choose which to keep.`}
              {notice.kind === "readOnly" &&
                `You have text on this device from ${formatDateTime(notice.draft.editedAt)} that was not saved, and this judgment can no longer be edited here.`}
              {notice.kind === "problem" && notice.message}
            </p>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {notice.kind === "changed" && (
                <>
                  <Button size="sm" disabled={draft.isSaving} onClick={() => void draft.keepMine()}>
                    Save mine over it
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void draft.discard()}>
                    Use the saved version
                  </Button>
                </>
              )}
              {(notice.kind === "changed" || notice.kind === "problem") && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void draft.copyText(draft.currentText())}
                >
                  Copy my text
                </Button>
              )}
              {notice.kind === "readOnly" && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void draft.copyText(notice.draft.contentText)}
                  >
                    Copy my text
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void draft.discard()}>
                    Discard
                  </Button>
                </>
              )}
              {notice.kind === "problem" && (
                <Button size="sm" variant="ghost" onClick={() => void draft.discard()}>
                  Discard
                </Button>
              )}
              {notice.kind === "restored" && (
                <Button size="sm" variant="ghost" onClick={draft.dismissNotice}>
                  OK
                </Button>
              )}
            </div>
          </div>
        )}
        {draft.kept === "session" && dirty && (
          <p className="text-xs text-muted-foreground">
            This device could not keep a copy. Save before you close the app.
          </p>
        )}
        {draft.ready ? (
          <RichTextEditor
            key={`${judgment.id}-${String(isDraft)}-${draft.editorKey}`}
            content={draft.initial}
            editable={isDraft && !draft.locked}
            placeholder="Write the judgment…"
            ariaLabel="Judgment text"
            onChange={draft.onChange}
            toolbarExtra={({ insertText }) => <QuickCodeInsert onInsert={insertText} />}
          />
        ) : (
          <Skeleton className="h-[200px] w-full" />
        )}
        {!isDraft && !judgment.content_text?.trim() && (
          <p className="text-sm italic text-muted-foreground">No content on record.</p>
        )}
      </CardContent>
    </Card>
  );
}

function LinksPanel({ judgmentId }: { judgmentId: string }) {
  const { data: matters, isPending: mattersPending } = useJudgmentDocketMatters(judgmentId);
  const { data: quickCodes, isPending: qcPending } = useJudgmentQuickCodes(judgmentId);

  return (
    <div className="mt-4 grid gap-4 sm:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Linked Docket Matters</CardTitle>
        </CardHeader>
        <CardContent>
          {mattersPending ? (
            <Skeleton className="h-16 w-full" />
          ) : !matters || matters.length === 0 ? (
            <EmptyState
              className="border-0 py-4"
              title="No linked matters"
              description="Judgments are linked to a matter from the Docket workspace."
              action={
                // Was a dead end: it named where to go with no way to get
                // there.
                <Button variant="outline" size="sm" asChild>
                  <Link to={ROUTES.docket}>Open the Docket</Link>
                </Button>
              }
            />
          ) : (
            <ul className="space-y-2 text-sm">
              {matters.map((m) => (
                <li key={m.id}>
                  {m.docket_matters ? (
                    <span>
                      <span className="font-medium text-foreground">
                        {m.docket_matters.matter_title}
                      </span>{" "}
                      <span className="text-muted-foreground">
                        (<span className="identifier">{m.docket_matters.case_number}</span>)
                      </span>
                    </span>
                  ) : (
                    <span className="italic text-muted-foreground">Matter unavailable</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>My Quick Codes</CardTitle>
        </CardHeader>
        <CardContent>
          {qcPending ? (
            <Skeleton className="h-16 w-full" />
          ) : !quickCodes || quickCodes.length === 0 ? (
            <EmptyState
              className="border-0 py-4"
              title="No associated Quick Codes"
              description="Quick Codes are associated from your Quick Codes workspace."
              action={
                <Button variant="outline" size="sm" asChild>
                  <Link to={ROUTES.quickCodes}>Open Quick Codes</Link>
                </Button>
              }
            />
          ) : (
            <ul className="space-y-2 text-sm">
              {quickCodes.map((qc) => (
                <li key={qc.id}>
                  {qc.quick_codes ? (
                    <span className="font-mono text-foreground">{qc.quick_codes.code_word}</span>
                  ) : (
                    <span className="italic text-muted-foreground">Unavailable</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
