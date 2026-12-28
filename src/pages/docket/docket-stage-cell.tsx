import { useId, useRef, useState, type FormEvent } from "react";
import { Download, Paperclip } from "lucide-react";
import { cn } from "@/lib/utils";
import { HintTooltip } from "@/components/ui/tooltip";
import { Input, type InputProps } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  BOARD_COLUMNS,
  isProcedureEmptyValue,
  procedureCellLabel,
  procedureCellMode,
  procedureCellTone,
  procedureEmptyValue,
  procedureHasClear,
  procedureSelectableValues,
  type ProcedureColumnKey,
  type WorkflowProtocol,
} from "@/lib/docket-procedure";
import { INGEST_FILE_ACCEPT } from "@/lib/ingest-source";
import { DECISION_GRANTED_STATUSES } from "@/lib/docket-procedure";
import {
  decisionAmountCaption,
  isProtectionCategory,
  type StageAdjournment,
} from "@/lib/docket-protocols";

const TONE_CLASS: Record<ReturnType<typeof procedureCellTone>, string> = {
  muted: "text-muted-foreground",
  progress: "bg-stage-progress/15 text-stage-progress-text",
  done: "bg-stage-done/15 text-stage-done-text",
  remand: "bg-stage-remand/20 text-stage-remand-text",
};

/** Ruling/Judgment-only: lets the cell attach the actual file, not just record a status (0074). */
export interface StageCellAttachments {
  hasFile: boolean;
  isUploading: boolean;
  onUpload: (file: File) => void;
  /** Per-file download actions — provided where full document metadata is already on hand (the matter detail page); omitted on the list/glance board, which only carries a boolean flag per row for performance. */
  files?: { id: string; file_name: string; onDownload: () => void }[];
}

export type StageCellAdjournment = StageAdjournment & {
  onSave: (adjourned: boolean, reason: string) => void;
};

/** One field and its Save button; Enter in the field saves too. */
function StageFieldForm({
  label,
  initialValue,
  saveLabel,
  onSave,
  ...inputProps
}: {
  label: string;
  initialValue: string;
  saveLabel: string;
  onSave: (value: string) => void;
} & Pick<InputProps, "type" | "inputMode" | "step" | "placeholder">) {
  const id = useId();
  const [draft, setDraft] = useState(initialValue);
  return (
    <form
      className="space-y-1.5"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        onSave(draft);
      }}
    >
      <label htmlFor={id} className="block text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <Input
        id={id}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        {...inputProps}
      />
      <Button type="submit" className="w-full">
        {saveLabel}
      </Button>
    </form>
  );
}

/**
 * One stage on the board. Choices open a menu; anything with a field to fill
 * in opens a dialog, because a menu takes over Tab and the arrow keys and so
 * leaves an input inside it out of reach of the keyboard.
 */
export function DocketStageCell({
  column,
  value,
  canEdit,
  isCurrent,
  compact,
  className,
  onChange,
  attachments,
  applicable = true,
  protocol,
  categoryName,
  adjournment,
}: {
  column: ProcedureColumnKey;
  value: string;
  canEdit: boolean;
  isCurrent?: boolean;
  compact?: boolean;
  className?: string;
  onChange: (next: string) => void;
  attachments?: StageCellAttachments;
  applicable?: boolean;
  protocol?: WorkflowProtocol;
  categoryName?: string | null;
  adjournment?: StageCellAdjournment;
}) {
  const columnMeta = BOARD_COLUMNS.find((item) => item.key === column);
  const mode = procedureCellMode(canEdit && applicable);
  const tone = applicable ? procedureCellTone(column, value) : "muted";
  const adjourned = adjournment?.adjourned === true;
  const baseLabel = applicable
    ? procedureCellLabel(value, { column, canEdit: canEdit && applicable, protocol })
    : "N/A";
  const label =
    applicable && adjourned
      ? isProcedureEmptyValue(value)
        ? "Adjourned"
        : `${baseLabel} · Adjourned`
      : baseLabel;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [formOpen, setFormOpen] = useState(false);
  const cellClassName = cn(
    "inline-flex max-w-full touch-manipulation items-center gap-1 rounded px-2 py-1 text-left text-xs font-medium",
    TONE_CLASS[tone],
    isCurrent && applicable && "ring-2 ring-match",
    compact ? "min-h-8" : "min-h-11 min-w-[5.5rem] lg:min-h-7",
    mode === "edit" && "cursor-pointer hover:brightness-110",
    !applicable && "cursor-default text-muted-foreground",
    className,
  );
  const hint = !applicable
    ? "Not on this classification's board"
    : mode === "edit"
      ? tone === "muted"
        ? "Click to record this stage"
        : "Click to update this stage"
      : adjourned && adjournment?.reason
        ? `Adjourned: ${adjournment.reason}`
        : label;

  const attachmentIcon = attachments?.hasFile && (
    <Paperclip className="h-3 w-3 shrink-0 opacity-80" aria-hidden />
  );

  if (!applicable) {
    return (
      <HintTooltip label={hint}>
        <span
          className={cellClassName}
          aria-label={`${column.replace(/_/g, " ")}: not on this board`}
        >
          N/A
        </span>
      </HintTooltip>
    );
  }

  if (mode === "read") {
    return (
      <HintTooltip label={hint}>
        <span className={cellClassName} aria-label={`${column.replace(/_/g, " ")}: ${label}`}>
          {label}
          {attachmentIcon}
        </span>
      </HintTooltip>
    );
  }

  const isDecision = columnMeta?.kind === "decision";
  const isProtection = isProtectionCategory(categoryName);
  const options = isDecision
    ? isProtection
      ? DECISION_GRANTED_STATUSES.map((status) => ({
          value: status,
          label: procedureCellLabel(status),
        }))
      : []
    : procedureSelectableValues(column, protocol);

  const adjournmentForm = adjournment ? (
    <StageFieldForm
      label="Adjournment reason"
      initialValue={adjournment.reason}
      placeholder="e.g. awaiting documentation"
      saveLabel="Save adjournment"
      onSave={(reason) => {
        adjournment.onSave(true, reason);
        setFormOpen(false);
      }}
    />
  ) : null;

  if (isDecision && !isProtection) {
    const amountCaption = decisionAmountCaption(categoryName);
    return (
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <HintTooltip label={hint}>
          <span className="inline-flex max-w-full">
            <DialogTrigger asChild>
              <button type="button" className={cellClassName} aria-label={`Decision: ${label}`}>
                {label}
              </button>
            </DialogTrigger>
          </span>
        </HintTooltip>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Decision</DialogTitle>
            <DialogDescription>Record the {amountCaption.toLowerCase()}.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <StageFieldForm
              label={amountCaption}
              initialValue={value}
              type="number"
              inputMode="decimal"
              step="any"
              saveLabel="Save"
              onSave={(amount) => {
                onChange(amount);
                setFormOpen(false);
              }}
            />
            {value && (
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                onClick={() => {
                  onChange("");
                  setFormOpen(false);
                }}
              >
                Clear
              </Button>
            )}
          </div>
          {adjournment && (
            <div className="space-y-2 border-t border-border pt-4">
              {adjournment.adjourned ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    {adjournment.reason ? `Adjourned: ${adjournment.reason}` : "Adjourned"}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    onClick={() => {
                      adjournment.onSave(false, "");
                      setFormOpen(false);
                    }}
                  >
                    Clear adjournment
                  </Button>
                </>
              ) : (
                adjournmentForm
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <>
      <DropdownMenu>
        <HintTooltip label={hint}>
          <span className="inline-flex max-w-full">
            <DropdownMenuTrigger asChild>
              <button
                ref={triggerRef}
                type="button"
                className={cellClassName}
                aria-label={`${column.replace(/_/g, " ")}: ${label}${attachments?.hasFile ? " (file attached)" : ""}`}
              >
                {label}
                {attachmentIcon}
              </button>
            </DropdownMenuTrigger>
          </span>
        </HintTooltip>
        <DropdownMenuContent
          align="start"
          collisionPadding={16}
          className="min-w-[11rem]"
          // The adjournment dialog has focus by the time the menu has faded out.
          onCloseAutoFocus={(event) => {
            if (formOpen) event.preventDefault();
          }}
        >
          {options.length > 0 && (
            <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
              {options.map((option) => (
                <DropdownMenuRadioItem key={option.value} value={option.value} className="min-h-10">
                  {option.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          )}
          {procedureHasClear(column) && value !== procedureEmptyValue(column) && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="min-h-10"
                onSelect={() => onChange(procedureEmptyValue(column))}
              >
                Clear
              </DropdownMenuItem>
            </>
          )}
          {attachments && (
            <>
              <DropdownMenuSeparator />
              {attachments.files?.map((file) => (
                <DropdownMenuItem
                  key={file.id}
                  className="min-h-10 truncate"
                  onSelect={() => file.onDownload()}
                >
                  <Download className="h-3.5 w-3.5" />
                  {file.file_name}
                </DropdownMenuItem>
              ))}
              <input
                ref={fileInputRef}
                type="file"
                accept={INGEST_FILE_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) attachments.onUpload(file);
                  e.target.value = "";
                }}
              />
              <DropdownMenuItem
                className="min-h-10"
                disabled={attachments.isUploading}
                onSelect={(e) => {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }}
              >
                <Paperclip className="h-3.5 w-3.5" />
                {attachments.isUploading
                  ? "Uploading…"
                  : attachments.hasFile
                    ? "Attach another file…"
                    : "Attach file…"}
              </DropdownMenuItem>
            </>
          )}
          {adjournment && (
            <>
              <DropdownMenuSeparator />
              {adjournment.adjourned ? (
                <DropdownMenuItem
                  className="min-h-10"
                  onSelect={() => adjournment.onSave(false, "")}
                >
                  Clear adjournment
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  className="min-h-10"
                  onSelect={() => {
                    // After the menu has closed: two modal layers must not overlap.
                    window.setTimeout(() => setFormOpen(true), 0);
                  }}
                >
                  Adjourn this stage…
                </DropdownMenuItem>
              )}
              {adjournment.adjourned && adjournment.reason ? (
                <DropdownMenuLabel className="pt-0 text-[11px] font-normal text-muted-foreground">
                  {adjournment.reason}
                </DropdownMenuLabel>
              ) : null}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {adjournment && (
        <Dialog open={formOpen} onOpenChange={setFormOpen}>
          <DialogContent
            className="sm:max-w-sm"
            // Opened from a menu item that is gone by now, so say where focus goes back to.
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              triggerRef.current?.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle>Adjourn this stage</DialogTitle>
              <DialogDescription>{columnMeta?.label}. The reason is optional.</DialogDescription>
            </DialogHeader>
            {adjournmentForm}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
