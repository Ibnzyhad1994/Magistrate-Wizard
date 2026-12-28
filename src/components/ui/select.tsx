import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * Themed select. Native `<select>` popups on Windows follow the OS chrome
 * (white list, light-blue hover) and ignore CSS, so this keeps the same
 * `<option>` children API but renders a DropdownMenu we can style.
 *
 * To assistive technology it is a select, not a menu: the button is a
 * `combobox` (named by its label, valued by its text) that opens a `listbox`
 * whose chosen `option` is `aria-selected`.
 */
export type SelectProps = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "size">;

type OptionItem = { value: string; label: string; disabled: boolean; group?: string };

function childText(node: React.ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(childText).join("");
  if (React.isValidElement(node)) {
    return childText((node.props as { children?: React.ReactNode }).children);
  }
  return "";
}

function pushOption(items: OptionItem[], child: React.ReactElement, group?: string) {
  if (child.type !== "option") return;
  const props = child.props as React.OptionHTMLAttributes<HTMLOptionElement>;
  items.push({
    value: String(props.value ?? childText(props.children)),
    label: childText(props.children),
    disabled: Boolean(props.disabled),
    group,
  });
}

function optionsFromChildren(children: React.ReactNode): OptionItem[] {
  const items: OptionItem[] = [];
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    if (child.type === "optgroup") {
      const groupProps = child.props as React.OptgroupHTMLAttributes<HTMLOptGroupElement> & {
        children?: React.ReactNode;
      };
      const group = String(groupProps.label ?? "");
      React.Children.forEach(groupProps.children, (option) => {
        if (React.isValidElement(option)) pushOption(items, option, group);
      });
      return;
    }
    pushOption(items, child);
  });
  return items;
}

/** Runs of options that share an `<optgroup>`, in source order. */
function sectionsFromOptions(options: OptionItem[]) {
  const sections: { group?: string; items: OptionItem[] }[] = [];
  for (const option of options) {
    const last = sections[sections.length - 1];
    if (last && last.group === option.group) last.items.push(option);
    else sections.push({ group: option.group, items: [option] });
  }
  return sections;
}

const Select = React.forwardRef<HTMLButtonElement, SelectProps>(
  (
    {
      className,
      children,
      value,
      defaultValue,
      onChange,
      onBlur,
      disabled,
      name,
      id,
      required,
      "aria-label": ariaLabel,
      "aria-invalid": ariaInvalid,
      "aria-describedby": ariaDescribedBy,
    },
    ref,
  ) => {
    const options = React.useMemo(() => optionsFromChildren(children), [children]);
    const isControlled = value !== undefined;
    const [internal, setInternal] = React.useState(String(defaultValue ?? ""));
    const current = isControlled ? String(value) : internal;
    const selected = options.find((opt) => opt.value === current) ?? options[0];
    const triggerRef = React.useRef<HTMLButtonElement>(null);
    React.useImperativeHandle(ref, () => triggerRef.current as HTMLButtonElement, []);
    const generatedId = React.useId();
    const triggerId = id ?? generatedId;
    // The listbox takes its name from the label, not from the button: inside
    // aria-labelledby a combobox stands for its value, never for its own name.
    const [labelId, setLabelId] = React.useState<string>();
    React.useLayoutEffect(() => {
      const label = triggerRef.current?.labels[0];
      if (label && !label.id) label.id = `${triggerId}-label`;
      setLabelId(label?.id);
    }, [triggerId]);
    const isPlaceholder = !current || selected?.value === "";

    function emit(next: string) {
      if (!isControlled) setInternal(next);
      onChange?.({
        target: { value: next, name: name ?? "" },
        currentTarget: { value: next, name: name ?? "" },
      } as React.ChangeEvent<HTMLSelectElement>);
    }

    return (
      <>
        {name ? <input type="hidden" name={name} value={current} required={required} /> : null}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger
            asChild
            role="combobox"
            aria-haspopup="listbox"
            aria-invalid={ariaInvalid}
            aria-required={required}
          >
            <button
              ref={triggerRef}
              type="button"
              id={triggerId}
              disabled={disabled}
              aria-label={ariaLabel}
              aria-describedby={ariaDescribedBy}
              onBlur={onBlur as React.FocusEventHandler<HTMLButtonElement> | undefined}
              className={cn(
                "relative flex min-h-11 w-full items-center rounded-md border border-input bg-card px-3 py-1 pr-8 text-left text-base shadow-none transition-colors lg:min-h-9 lg:text-sm",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                "disabled:cursor-not-allowed disabled:opacity-50",
                isPlaceholder ? "text-muted-foreground" : "text-foreground",
                className,
              )}
            >
              <span className="truncate">{selected?.label || "Select…"}</span>
              <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            role="listbox"
            aria-label={ariaLabel}
            aria-labelledby={ariaLabel ? undefined : labelId}
            align="start"
            className="pointer-events-auto z-popover max-h-80 w-[var(--radix-dropdown-menu-trigger-width)] min-w-[12rem] overflow-y-auto border-border bg-card p-1 text-foreground"
          >
            {sectionsFromOptions(options).map((section, index) => {
              const items = section.items.map((opt, optIndex) => (
                <DropdownMenuItem
                  key={opt.value || `__empty-${optIndex}`}
                  role="option"
                  aria-selected={opt === selected}
                  disabled={opt.disabled}
                  onSelect={() => emit(opt.value)}
                  className={cn(
                    "cursor-pointer",
                    opt.value === current && "bg-foreground/10",
                    !opt.value && "text-muted-foreground",
                  )}
                >
                  {opt.label}
                </DropdownMenuItem>
              ));
              return section.group ? (
                <DropdownMenuGroup key={index} aria-label={section.group}>
                  <DropdownMenuLabel className="eyebrow text-muted-foreground">
                    {section.group}
                  </DropdownMenuLabel>
                  {items}
                </DropdownMenuGroup>
              ) : (
                <React.Fragment key={index}>{items}</React.Fragment>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    );
  },
);
Select.displayName = "Select";

export { Select };
