import { Button, Textarea } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/overlay";
import { validateJsonText } from "../utils/validation";

interface JsonEditorProps {
  value?: string;
  onChange?: (value: string) => void;
  rows?: number;
  placeholder?: string;
}

export default function JsonEditor({
  value = "",
  onChange,
  rows = 8,
  placeholder = "留空表示不配置",
}: JsonEditorProps) {
  const toast = useToast();
  const handleFormat = () => {
    const error = validateJsonText(value);
    if (error) {
      toast.error(error);
      return;
    }
    onChange?.(JSON.stringify(JSON.parse(value), null, 2));
  };

  return (
    <div className="flex w-full flex-col gap-1">
      <Textarea
        className="msg-json-editor resize-y"
        style={{ minHeight: rows * 22 }}
        value={value}
        rows={rows}
        spellCheck={false}
        placeholder={placeholder}
        onChange={(event) => onChange?.(event.target.value)}
      />
      <div className="flex min-h-6 items-center justify-between gap-2">
        <span className="text-[11.5px] text-muted">留空表示不配置</span>
        <Button size="xs" variant="ghost" onClick={handleFormat} disabled={!value.trim()}>
          格式化
        </Button>
      </div>
    </div>
  );
}
